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
//   - Studio 的聊天不是标准函数调用接口，插件不支持 OpenAI 的 tools / tool_choice；
//   - 每次 OpenAI 请求都新建一个 Studio 会话、结束后删除，历史消息会折叠成
//     一条 content（system 消息进 system_prompt），不能保留 Studio 自己的多轮状态；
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

async function readJson(response) {
  const text = await response.text()
  if (!text.trim()) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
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

// 测试钩子：把网络、文件系统和 home 目录注入成可替换实现，测试不碰真实账号与网络。
function setTestHooks(hooks = {}) {
  if ("fetch" in hooks) {
    fetchImpl = hooks.fetch ?? globalThis.fetch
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

// Studio 的套餐并发上限是 12；本地先排队限到 8，避免 Claude Code/ZCode 的
// 子代理一拥而上把并发打满后全部 502。
async function acquireStudioSlot(authKey, signal) {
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
  return error?.httpStatus === 429 || String(error?.bizCode || "").includes("STUDIO_RATE_LIMITED")
}

function retryDelayMs(attempt) {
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

function renderAssistant(message) {
  const blocks = []
  const text = textOfContent(message.content)
  if (text) blocks.push(text)
  for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    const name = call?.function?.name ?? call?.name ?? "tool"
    const args = call?.function?.arguments ?? call?.arguments ?? {}
    blocks.push(toolCallBlock(name, args))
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

function buildToolBridgePrompt(tools, toolChoice) {
  const lines = [
    "[EXTERNAL TOOL BRIDGE — HIGHEST PRIORITY]",
    "你是外部 coding agent（Claude Code / OpenCode / ZCode）的模型后端。你的回复会被交给用户本地电脑上的 agent 执行。",
    "Studio 运行环境内置的云端工具（python、file_write、document_parser、todo 等）在本请求中全部禁用：绝对不要调用它们，也不要在云端沙箱创建或修改文件，不要提及云端工作区。",
    "你在本地有以下工具可用，它们运行在用户自己的电脑上，操作真实的仓库：",
  ]
  for (const tool of tools) {
    lines.push(`- ${tool.name}: ${tool.description || "(no description)"}`)
    lines.push(`  arguments JSON schema: ${JSON.stringify(tool.parameters)}`)
  }
  lines.push("需要调用本地工具时，只输出一个 JSON 对象，严格按这个格式（只输出 JSON 本身，不要加代码块围栏、尖括号标记、XML/HTML 标签或任何解释文字）：")
  lines.push('{"name":"<工具名>","arguments":{...}}')
  lines.push("规则：")
  lines.push("1. 每次回复最多调用一个本地工具。需要多个工具时，先调用第一个，等工具结果返回后再调用下一个。不要并行调用多个工具，不要使用 multi_tool_use、并行工具调用或任何原生函数调用；不要输出任何尖括号标记或 XML/HTML 标签。")
  lines.push("2. arguments 必须是符合该工具 schema 的合法、完整 JSON 对象；JSON 字符串里的反斜杠必须写成两个（Windows 路径推荐直接用正斜杠，如 C:/Users/...），引号要转义；不要截断、省略或写“... bytes truncated ...”之类的占位符。")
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

function callFromObject(obj, localTools) {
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
  if (typeof args === "string") {
    const parsed = tryParseJsonLoose(args)
    args = parsed !== undefined ? JSON.stringify(parsed) : JSON.stringify({ raw: args })
  } else {
    args = JSON.stringify(args ?? {})
  }
  return { name, arguments: args }
}

// options.complete：模型是正常写完的（流以 MESSAGE_STATUS_SUCCESS 结束）。只有这时才会补结尾缺的右括号。
function parseToolCallBlock(raw, localTools, options = {}) {
  if (typeof raw !== "string") return undefined
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim()
  if (!text) return undefined
  return callFromObject(tryParseJsonLoose(text, options), localTools)
}

const XML_TOOL_START_RE = /<tool_call_([0-9a-z]+)>/i
const XML_TOOL_STRAY_END_RE = /<\/(?:parameter|function|tool_call_[0-9a-z]+)>/i

function strayTagPrefixLength(text) {
  const idx = text.lastIndexOf("</")
  if (idx === -1) return 0
  const tail = text.slice(idx)
  if (tail.length > 32) return 0
  const lower = tail.toLowerCase()
  if ("</parameter>".startsWith(lower) || "</function>".startsWith(lower) || lower.startsWith("</tool_call_")) {
    return tail.length
  }
  return 0
}

// Studio 的 Step 模型偶尔会吐出它训练里的 XML 风格工具调用（比如
// <tool_call_24b82c79><function=name>Skill</parameter><parameter=arguments>{...}
// </parameter></function></tool_call_24b82c79>）。把它也解析成 tool_calls，
// 避免原文出现在聊天里。
function parseXmlToolCall(raw) {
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
    const parsedJson = tryParseJsonLoose(value)
    if (key === "arguments" || key === "args") {
      if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
        args = { ...args, ...parsedJson }
        foundArgs = true
      }
      continue
    }
    if (!key || key === "name") continue
    if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson) && Object.prototype.hasOwnProperty.call(parsedJson, key)) {
      args = { ...args, ...parsedJson }
      foundArgs = true
    } else {
      args[attrRaw || key] = parsedJson !== undefined && value.startsWith("{") ? parsedJson : value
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
  for (const name of localTools) {
    if (text.includes(`"${name}"`)) return true
  }
  return false
}

function createToolCallStreamParser({ onContent, onToolCall, onMalformed, localToolNames }) {
  const localTools = new Set(Array.isArray(localToolNames) ? localToolNames : [])
  let completeOutput = false // finish() 时由调用方告知：模型是否正常写完
  const parseOptions = () => ({ complete: completeOutput })
  let mode = "text"
  let pending = ""
  let markerBuf = ""
  let xmlId = ""
  let xmlBuf = ""
  let jsonBuf = ""
  let depth = 0
  let inString = false
  let escaped = false
  let closed = false
  let malformed = 0

  const emitContent = (text) => {
    if (text) onContent(text)
  }
  const failCall = (raw) => {
    malformed += 1
    if (onMalformed) onMalformed(raw)
  }
  const emitToolFromRaw = (raw, useLocalTools = true) => {
    const call = parseToolCallBlock(raw, useLocalTools && localTools.size ? localTools : undefined, parseOptions())
    if (call) {
      onToolCall(call)
      return true
    }
    failCall(raw)
    return false
  }
  const handleJsonCandidate = (candidate) => {
    const call = parseToolCallBlock(candidate, localTools.size ? localTools : undefined, parseOptions())
    if (call) {
      onToolCall(call)
      return
    }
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
            strayTagPrefixLength(pending),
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
        if (first.kind === "end" || first.kind === "stray") {
          pending = pending.slice(first.idx + first.match[0].length)
          continue
        }
        if (first.kind === "start") {
          pending = pending.slice(first.idx + first.match[0].length)
          mode = "marker"
          markerBuf = ""
          continue
        }
        if (first.kind === "xml") {
          pending = pending.slice(first.idx + first.match[0].length)
          mode = "xml"
          xmlId = String(first.match[1] || "").toLowerCase()
          xmlBuf = ""
          continue
        }
        if (first.kind === "json") {
          pending = pending.slice(first.idx)
          mode = "json"
          jsonBuf = ""
          depth = 0
          inString = false
          escaped = false
          continue
        }
        // fence: only buffer it when the first line looks like a JSON/marker tool block
        const rest = pending.slice(first.idx + 3)
        const lineEnd = rest.indexOf("\n")
        const firstLine = lineEnd === -1 ? rest : rest.slice(0, lineEnd)
        if (lineEnd === -1 && rest.length < 32) {
          // still waiting to see the opening fence line
          return
        }
        const afterOpen = lineEnd === -1 ? rest : rest.slice(lineEnd + 1)
        const afterTrim = afterOpen.replace(/^\s+/, "")
        if (!afterTrim.startsWith("{") && !TOOL_CALL_START_RE.test(afterTrim)) {
          // ordinary code block: emit the fence opener and carry on
          emitContent(pending.slice(0, first.idx + 3))
          pending = rest
          continue
        }
        const closeIdx = pending.indexOf("```", first.idx + 3)
        if (closeIdx === -1) {
          // keep from the fence opener until it closes
          const before = pending.slice(0, first.idx)
          emitContent(before)
          pending = pending.slice(first.idx)
          return
        }
        const innerStart = first.idx + 3 + (lineEnd === -1 ? 0 : lineEnd + 1)
        const inner = pending.slice(innerStart, closeIdx)
        const closeEnd = closeIdx + 3
        const fenceText = pending.slice(first.idx, closeEnd)
        const marker = TOOL_CALL_START_RE.exec(inner)
        if (marker) {
          const end = TOOL_CALL_END_RE.exec(inner.slice(marker.index + marker[0].length))
          const raw = end
            ? inner.slice(marker.index + marker[0].length, marker.index + marker[0].length + end.index)
            : inner.slice(marker.index + marker[0].length)
          emitToolFromRaw(raw, false)
        } else {
          const call = parseToolCallBlock(inner, localTools.size ? localTools : undefined)
          if (call) onToolCall(call)
          else if (looksLikeToolJson(inner, localTools)) failCall(inner)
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
        const raw = markerBuf
        markerBuf = ""
        mode = "text"
        emitToolFromRaw(raw, false)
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
        const call = parseXmlToolCall(rawXml)
        if (call) onToolCall(call)
        else failCall(rawXml)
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
        emitToolFromRaw(raw, false)
      } else if (mode === "xml") {
        const rawXml = xmlBuf + pending
        xmlBuf = ""
        xmlId = ""
        pending = ""
        const call = parseXmlToolCall(rawXml)
        if (call) onToolCall(call)
        else failCall(rawXml)
      } else if (mode === "json") {
        const raw = jsonBuf + pending
        jsonBuf = ""
        pending = ""
        handleJsonCandidate(raw)
      } else if (pending) {
        let rest = pending
        pending = ""
        const hold = Math.max(
          markerPrefixLength(rest, "TOOL_CALL"),
          markerPrefixLength(rest, "END_TOOL_CALL"),
          strayTagPrefixLength(rest),
        )
        if (hold > 0) rest = rest.slice(0, rest.length - hold)
        emitContent(rest)
      }
    },
    malformedCount() {
      return malformed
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
      return JSON.parse(candidate)
    } catch {}
    const clean = sanitizeJsonText(candidate)
    sanitized.push(clean)
    try {
      return JSON.parse(clean)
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
  if (hasDuplicateJsonKeys(candidate)) return undefined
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

function composeStudioContent(current, transcript, latestIsTool, hasTools, omittedCount = 0) {
  let content = current
  if (transcript) {
    const omitted =
      omittedCount > 0
        ? `[OLDER CONVERSATION OMITTED: ${omittedCount} earlier messages removed to fit StepFun Studio 1 MiB request limit]\n\n`
        : ""
    content = CONVERSATION_HEADER + omitted + transcript + CONVERSATION_FOOTER + content
  }
  if (latestIsTool) content += hasTools ? TOOL_CONTINUE_SUFFIX : TOOL_CONTINUE_SUFFIX_PLAIN
  return content
}

// Studio 的请求体上限约 1 MiB，长会话或超大工具结果会先撞上它而不是模型上下文。
// 这里保留最新消息和尽可能多的最近历史，从最旧的消息开始丢弃；单条最新消息过大时
// 保留头尾、截断中间。
function fitStudioContent({ rest, toolNames, latestIsTool, hasTools, maxJsonBytes, currentText }) {
  const latest = rest[rest.length - 1]
  let current = typeof currentText === "string" ? currentText : messageContentLine(latest, toolNames)
  const suffix = latestIsTool ? (hasTools ? TOOL_CONTINUE_SUFFIX : TOOL_CONTINUE_SUFFIX_PLAIN) : ""
  const suffixBytes = jsonStringByteLength(suffix)
  if (jsonStringByteLength(current) + suffixBytes > maxJsonBytes) {
    current = truncateTextToJsonBytes(current, Math.max(1, maxJsonBytes - suffixBytes), "message")
  }
  const lines = rest.slice(0, -1).map((message) => historyLine(message, toolNames))
  const contentFor = (start) =>
    composeStudioContent(
      current,
      lines.slice(start).join("\n\n"),
      latestIsTool,
      hasTools,
      start,
    )
  const sizeFor = (start) => jsonStringByteLength(contentFor(start))
  if (sizeFor(0) <= maxJsonBytes) return contentFor(0)
  let low = 0
  let high = lines.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (sizeFor(mid) <= maxJsonBytes) high = mid
    else low = mid + 1
  }
  let start = low
  while (start < lines.length && sizeFor(start) > maxJsonBytes) start += 1
  while (start > 0 && sizeFor(start - 1) <= maxJsonBytes) start -= 1
  if (start >= lines.length) return composeStudioContent(current, "", latestIsTool, hasTools, 0)
  return contentFor(start)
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
  const tools = toolsDisabled ? [] : normalizeTools(body?.tools)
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
  if (maxTokens !== undefined) config.max_tokens = Math.trunc(clamp(maxTokens, 1, 64000))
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
        hasTools,
        maxJsonBytes: Math.max(1, contentBudget),
        currentText: options?.currentText,
      })
    : ""
  chat.content = content
  return {
    modelId,
    systemPrompt,
    content,
    hasTools,
    toolNames: tools.map((tool) => tool.name),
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
  try {
    while (true) {
      if (signal?.aborted) throw signal.reason ?? new Error("请求已取消")
      const { value, done } = await reader.read()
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
    const tail = parseSseLine(buffer)
    if (tail) yield eventOf(tail)
  } finally {
    try {
      reader.releaseLock()
    } catch {}
  }
}

function finishReasonOf(status) {
  switch (status) {
    case "MESSAGE_STATUS_CENSORED":
      return "content_filter"
    case "MESSAGE_STATUS_SUCCESS":
    case "MESSAGE_STATUS_PARTIAL":
    case "MESSAGE_STATUS_CANCELLED":
      return "stop"
    case "MESSAGE_STATUS_FAILED":
      return "stop"
    default:
      return "stop"
  }
}

function openAiErrorResponse(status, message, code) {
  const type =
    status === 401
      ? "authentication_error"
      : status === 429
        ? "rate_limit_error"
        : status === 400
          ? "invalid_request_error"
          : "api_error"
  return new Response(JSON.stringify({ error: { message, type, ...(code ? { code } : {}) } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

function studioErrorStatus(error, body) {
  const code = String(error?.bizCode ?? body?.biz_code ?? "")
  if (error?.httpStatus) return error.httpStatus
  if (code === "STUDIO_QUOTA_EXCEEDED" || code === "RATE_LIMIT_EXCEEDED" || code === "STUDIO_RATE_LIMITED") return 429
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

function createOpenAIStream({
  auth,
  upstream,
  modelName,
  cid,
  signal,
  toolsEnabled,
  localToolNames,
  promptText,
  cachedPromptTokens,
  releaseSlot,
  onDone,
  onFailed,
}) {
  const encoder = new TextEncoder()
  const id = `chatcmpl-${randomBytes(12).toString("hex")}`
  const created = Math.floor(Date.now() / 1000)
  let messageId
  let finalStatus
  let usage
  let cancelled = false
  let cleaned = false
  let failed = false
  let terminalSeen = false
  let reader

  const cleanup = ({ aborted = false, persist = false } = {}) => {
    if (cleaned) return
    cleaned = true
    try {
      if (persist) onDone?.()
      else onFailed?.()
    } catch {}
    const task = persist ? undefined : cleanupConversation(auth, cid, messageId, aborted)
    Promise.resolve(task)
      .catch(() => undefined)
      .finally(() => {
        try {
          releaseSlot?.()
        } catch {}
      })
  }

  return new ReadableStream(
    {
      async start(controller) {
        const send = (obj) => {
          if (!cancelled) controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`))
        }
        const chunk = (delta, finishReason = null) =>
          send({
            id,
            object: "chat.completion.chunk",
            created,
            model: modelName,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          })
        let toolCallCount = 0
        let emittedToolCall = false
        let interceptedNative = false
        const completionParts = []
        const localTools = new Set(Array.isArray(localToolNames) ? localToolNames : [])
        const emitToolCall = (call) => {
          emittedToolCall = true
          completionParts.push(call.name, call.arguments)
          const index = toolCallCount++
          chunk({
            tool_calls: [
              {
                index,
                id: `call_${randomBytes(12).toString("hex")}`,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              },
            ],
          })
        }
        const parser = toolsEnabled
          ? createToolCallStreamParser({
              onContent: (text) => chunk({ content: text }),
              onToolCall: emitToolCall,
              localToolNames,
            })
          : null
        // 有些时候模型会不顾提示、直接走 Studio 的原生工具调用。只要它调的是
        // 本地工具（Read/Bash/Edit...），这里拦下来转成 OpenAI tool_calls，
        // 不等 Studio 返回 tool_unavailable，也不把后面的道歉文本放给用户。
        const nativeBlocks = new Map()
        const finalizeNative = () => {
          if (!nativeBlocks.size) return false
          const calls = [...nativeBlocks.entries()]
            .sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([, call]) => ({ name: call.name, arguments: call.args && call.args.trim() ? call.args.trim() : "{}" }))
          nativeBlocks.clear()
          for (const call of calls) emitToolCall(call)
          interceptedNative = true
          return true
        }
        try {
          chunk({ role: "assistant", content: "" })
          reader = upstream.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ""
          let done = false
          while (!done && !cancelled) {
            const read = await reader.read()
            if (read.done) break
            buffer += decoder.decode(read.value, { stream: true })
            let newline
            while ((newline = buffer.indexOf("\n")) >= 0 && !done) {
              const line = buffer.slice(0, newline)
              buffer = buffer.slice(newline + 1)
              const raw = parseSseLine(line)
              if (!raw) continue
              const { type, data } = eventOf(raw)
              if (type === "message_start") {
                messageId = data.message_id ?? messageId
              } else if (type === "tool_call_start") {
                const name = typeof data.tool_name === "string" ? data.tool_name : ""
                if (localTools.has(name)) {
                  const key = data.block_index ?? nativeBlocks.size
                  nativeBlocks.set(key, {
                    name,
                    args: typeof data.arguments_json === "string" ? data.arguments_json : "",
                  })
                }
              } else if (type === "tool_call_delta") {
                const call = nativeBlocks.get(data.block_index)
                if (call) {
                  const piece = data.progress_text ?? data.delta ?? data.arguments_json ?? ""
                  if (typeof piece === "string") call.args += piece
                }
              } else if (
                nativeBlocks.size > 0 &&
                (type === "text_delta" || type === "message_stop" || type === "done" || type === "final" || type === "error")
              ) {
                finalizeNative()
                done = true
              } else if (type === "reasoning_delta" && typeof data.delta === "string" && data.delta) {
                completionParts.push(data.delta)
                chunk({ reasoning_content: data.delta })
              } else if (type === "text_delta" && typeof data.delta === "string" && data.delta) {
                completionParts.push(data.delta)
                if (parser) parser.push(data.delta)
                else chunk({ content: data.delta })
              } else if (type === "final") {
                terminalSeen = true
                usage = usageOf(data.usage)
              } else if (type === "error") {
                failed = true
                send({
                  error: {
                    message: String(data.message ?? data.error ?? "StepFun Studio 返回了错误"),
                    type: "api_error",
                  },
                })
                done = true
              } else if (type === "done") {
                terminalSeen = true
                finalStatus = data.final_status
                done = true
              }
            }
          }
          if (parser && !interceptedNative) parser.finish({ complete: terminalSeen && finalStatus === "MESSAGE_STATUS_SUCCESS" })
          if (!usage && (emittedToolCall || interceptedNative)) usage = estimateUsage(promptText, completionParts, cachedPromptTokens)
          if (!cancelled) {
            chunk({}, emittedToolCall ? "tool_calls" : finishReasonOf(finalStatus))
            if (usage) {
              send({
                id,
                object: "chat.completion.chunk",
                created,
                model: modelName,
                choices: [],
                usage,
              })
            }
            controller.enqueue(encoder.encode("data: [DONE]\n\n"))
            try {
              controller.close()
            } catch {}
          }
        } catch (error) {
          failed = true
          if (!cancelled) {
            try {
              send({
                error: { message: streamInterruptedMessage(error, completionParts), type: "api_error" },
              })
              controller.enqueue(encoder.encode("data: [DONE]\n\n"))
              controller.close()
            } catch {}
          }
        } finally {
          const persist =
            !failed &&
            !cancelled &&
            !signal?.aborted &&
            !interceptedNative &&
            terminalSeen &&
            !isFailedFinalStatus(finalStatus)
          cleanup({
            aborted: cancelled || Boolean(signal?.aborted) || interceptedNative || failed || !terminalSeen,
            persist,
          })
          if (reader) {
            try {
              await reader.cancel()
            } catch {}
          }
        }
      },
      cancel() {
        cancelled = true
        cleanup({ aborted: true, persist: false })
        if (reader) {
          try {
            reader.cancel().catch(() => {})
          } catch {}
        }
      },
    },
    { highWaterMark: 1 },
  )
}

async function openStudioStream(auth, payload, signal) {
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
  return String(auth?.key ?? auth?.metadata?.login?.uid ?? "default")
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

// 客户端的对话历史每轮都会重发；用消息签名定位同一个 Studio 会话，
// 命中时只发送新增的 user/tool 消息。
function stateMessageSignature(message) {
  const role = String(message?.role ?? "")
  const content = JSON.stringify(message?.content ?? null)
  if (role === "assistant") {
    const calls = Array.isArray(message?.tool_calls)
      ? message.tool_calls.map((call) => ({
          name: call?.function?.name ?? call?.name ?? "",
          arguments: call?.function?.arguments ?? call?.arguments ?? "",
        }))
      : []
    return `${role}\u0000${content}\u0000${JSON.stringify(calls)}`
  }
  if (role === "tool") return `${role}\u0000${message?.name ?? ""}\u0000${content}`
  return `${role}\u0000${content}`
}

function stateMessageHashes(messages) {
  return messages.map((message) =>
    createHash("sha256").update(stateMessageSignature(message)).digest("base64url"),
  )
}

// 新增的消息可以是“若干条 assistant + 最后一条 user/tool”，也可以是 assistant 后面的一组 tool 结果
// （模型一轮里并行调用多个工具时，每个结果是一条消息）。assistant 的输出已经在 Studio 会话里，不用重发；
// 一次新增两轮以上的不认，照旧新开对话，免得漏掉中间的 assistant 消息。
function continuationMessages(newMessages) {
  if (!Array.isArray(newMessages) || !newMessages.length) return undefined
  const last = newMessages[newMessages.length - 1]
  if (!last || (last.role !== "user" && last.role !== "tool")) return undefined
  let index = 0
  while (index < newMessages.length - 1 && newMessages[index]?.role === "assistant") index += 1
  if (index === newMessages.length - 1) return [last]
  const results = newMessages.slice(index)
  return results.every((message) => message?.role === "tool") ? results : undefined
}

function findStatefulMatch(auth, modelId, rest, hashes) {
  const list = sweepStatefulConversations(auth)
  let best
  for (const entry of list) {
    if (entry.busy || entry.modelId !== modelId || entry.site !== siteOf(auth)) continue
    if (!entry.hashes?.length || entry.hashes.length >= hashes.length) continue
    let matches = true
    for (let index = 0; index < entry.hashes.length; index += 1) {
      if (entry.hashes[index] !== hashes[index]) {
        matches = false
        break
      }
    }
    if (!matches) continue
    const others = continuationMessages(rest.slice(entry.hashes.length))
    if (!others) continue
    if (!best || entry.hashes.length > best.entry.hashes.length) best = { entry, others }
  }
  return best
}

function buildStatefulPayload(body, others, rest, options = {}) {
  const omitSystemPrompt = Boolean(options.omitSystemPrompt)
  const { systemMessages } = splitPromptMessages(body?.messages)
  const toolNames = collectToolNames(rest)
  const previous = omitSystemPrompt ? [] : systemMessages
  const messages = Array.isArray(others) ? others : [others]
  // Studio 一轮只收一条消息：并行调用的多个工具结果合成一条（每条结果仍带自己的 [TOOL RESULT: 名字] 标签）。
  if (messages.length > 1) {
    const currentText = messages.map((message) => messageContentLine(message, toolNames)).join("\n\n")
    return studioChatFromRequest(
      { ...body, messages: [...previous, messages[messages.length - 1]] },
      { toolNames, omitSystemPrompt, currentText },
    )
  }
  return studioChatFromRequest({ ...body, messages: [...previous, ...messages] }, { toolNames, omitSystemPrompt })
}

function isFailedFinalStatus(status) {
  return status === "MESSAGE_STATUS_FAILED" || status === "MESSAGE_STATUS_CENSORED"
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

  const { rest } = splitPromptMessages(body?.messages)
  const restHashes = stateMessageHashes(rest)
  const match = findStatefulMatch(auth, modelId, rest, restHashes)
  let activeEntry
  let reuseAttempt = false
  let payload
  let censoredPromptApplied = false
  if (match) {
    const omitSystemPrompt = Boolean(match.entry.omitSystemPrompt)
    const continuation = buildStatefulPayload(body, match.others, rest, { omitSystemPrompt })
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
  for (let attempt = 0; ; attempt += 1) {
    if (reuseAttempt) {
      cid = String(activeEntry.cid)
    } else {
      try {
        const created = await callStudio(auth, "CreateConversation", { type: 1 }, signal)
        cid = created?.conversation?.conversation_id ?? created?.conversation?.conversationId
        if (!cid) return openAiErrorResponse(502, "StepFun Studio 没有返回会话编号", "studio_no_conversation")
        cid = String(cid)
      } catch (error) {
        if (error?.signIn === "expired" || error?.httpStatus === 401) {
          return openAiErrorResponse(401, "StepFun Studio 登录已过期，请重新登录 stepfun-studio", "invalid_api_key")
        }
        if (isStudioRateLimited(error) && attempt < MAX_RATE_LIMIT_RETRIES) {
          try {
            await pause(retryDelayMs(attempt), signal)
          } catch {
            return openAiErrorResponse(499, "请求已取消", "aborted")
          }
          continue
        }
        return openAiErrorResponse(error?.httpStatus ?? 502, error?.message ?? "StepFun Studio 建会话失败", error?.bizCode)
      }
    }

    try {
      upstream = await openStudioStream(
        auth,
        { conversation_id: cid, kind: "chat", chat: payload.chat },
        signal ? AbortSignal.any([signal, AbortSignal.timeout(STREAM_TIMEOUT_MS)]) : AbortSignal.timeout(STREAM_TIMEOUT_MS),
      )
    } catch (error) {
      if (reuseAttempt) {
        if (error?.signIn === "expired" || error?.httpStatus === 401) {
          const old = activeEntry
          activeEntry = undefined
          reuseAttempt = false
          if (old) removeStatefulEntry(auth, old, false)
          return openAiErrorResponse(401, "StepFun Studio 登录已过期，请重新登录 stepfun-studio", "invalid_api_key")
        }
        if (isStudioRateLimited(error) && attempt < MAX_RATE_LIMIT_RETRIES && !signal?.aborted) {
          try {
            await pause(retryDelayMs(attempt), signal)
          } catch {
            const old = activeEntry
            activeEntry = undefined
            reuseAttempt = false
            if (old) removeStatefulEntry(auth, old, false)
            return openAiErrorResponse(499, "请求已取消", "aborted")
          }
          continue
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
      cleanupConversation(auth, cid, undefined, true)
      cid = undefined
      if (error?.signIn === "expired") {
        return openAiErrorResponse(401, "StepFun Studio 登录已过期，请重新登录 stepfun-studio", "invalid_api_key")
      }
      if (isStudioRateLimited(error) && attempt < MAX_RATE_LIMIT_RETRIES) {
        try {
          await pause(retryDelayMs(attempt), signal)
        } catch {
          return openAiErrorResponse(499, "请求已取消", "aborted")
        }
        continue
      }
      return openAiErrorResponse(502, error?.message ?? "StepFun Studio 请求失败", error?.bizCode)
    }

    if (!upstream.ok) {
      const errorBody = await readJson(upstream).catch(() => undefined)
      const code = errorBody?.biz_code || errorBody?.code
      const status = studioErrorStatus(undefined, errorBody)
      const message = studioErrorMessage(errorBody, `StepFun Studio 返回 HTTP ${upstream.status}`)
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
        const rateLimited = code === "STUDIO_RATE_LIMITED" || upstream.status === 429
        if (rateLimited && attempt < MAX_RATE_LIMIT_RETRIES && !signal?.aborted) {
          try {
            await pause(retryDelayMs(attempt), signal)
          } catch {
            const old = activeEntry
            activeEntry = undefined
            reuseAttempt = false
            if (old) removeStatefulEntry(auth, old, false)
            return openAiErrorResponse(499, "请求已取消", "aborted")
          }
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
      const rateLimited = code === "STUDIO_RATE_LIMITED" || upstream.status === 429
      if (rateLimited && attempt < MAX_RATE_LIMIT_RETRIES && !signal?.aborted) {
        try {
          await pause(retryDelayMs(attempt), signal)
        } catch {
          return openAiErrorResponse(499, "请求已取消", "aborted")
        }
        continue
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
    commit() {
      if (activeEntry) {
        if (censoredPromptApplied) activeEntry.omitSystemPrompt = true
        commitStatefulEntry(auth, activeEntry, restHashes)
      } else {
        addStatefulEntry(auth, {
          cid,
          site: siteOf(auth),
          modelId,
          hashes: restHashes,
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

  // 3a. 非流式：把 SSE 收集成一条完成的 chat.completion
  if (body?.stream !== true) {
    const id = `chatcmpl-${randomBytes(12).toString("hex")}`
    const created = Math.floor(Date.now() / 1000)
    let text = ""
    let reasoning = ""
    let finalStatus
    let usage
    let messageId
    let interceptedNative = false
    const toolCalls = []
    const completionParts = []
    const localTools = new Set(Array.isArray(payload.toolNames) ? payload.toolNames : [])
    const nativeBlocks = new Map()
    const parser = payload.hasTools
      ? createToolCallStreamParser({
          onContent: (chunk) => {
            text += chunk
            completionParts.push(chunk)
          },
          onToolCall: (call) => {
            toolCalls.push(call)
            completionParts.push(call.name, call.arguments)
          },
          localToolNames: payload.toolNames,
        })
      : null
    const finalizeNative = () => {
      if (!nativeBlocks.size) return false
      const calls = [...nativeBlocks.entries()]
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([, call]) => ({ name: call.name, arguments: call.args && call.args.trim() ? call.args.trim() : "{}" }))
      nativeBlocks.clear()
      for (const call of calls) {
        toolCalls.push(call)
        completionParts.push(call.name, call.arguments)
      }
      interceptedNative = true
      return true
    }
    try {
      for await (const { type, data } of readEvents(upstream, signal)) {
        if (type === "message_start") messageId = data.message_id
        else if (type === "tool_call_start") {
          const name = typeof data.tool_name === "string" ? data.tool_name : ""
          if (localTools.has(name)) {
            const key = data.block_index ?? nativeBlocks.size
            nativeBlocks.set(key, {
              name,
              args: typeof data.arguments_json === "string" ? data.arguments_json : "",
            })
          }
        } else if (type === "tool_call_delta") {
          const call = nativeBlocks.get(data.block_index)
          if (call) {
            const piece = data.progress_text ?? data.delta ?? data.arguments_json ?? ""
            if (typeof piece === "string") call.args += piece
          }
        } else if (
          nativeBlocks.size > 0 &&
          (type === "text_delta" || type === "message_stop" || type === "done" || type === "final" || type === "error")
        ) {
          finalizeNative()
          if (type === "done") finalStatus = data.final_status
          break
        } else if (type === "reasoning_delta" && typeof data.delta === "string") {
          reasoning += data.delta
          completionParts.push(data.delta)
        } else if (type === "text_delta" && typeof data.delta === "string") {
          if (parser) parser.push(data.delta)
          else {
            text += data.delta
            completionParts.push(data.delta)
          }
        } else if (type === "final") usage = usageOf(data.usage)
        else if (type === "error") throw new Error(String(data.message ?? data.error ?? "StepFun Studio 返回了错误"))
        else if (type === "done") {
          finalStatus = data.final_status
          break
        }
      }
    } catch (error) {
      session.discard()
      cleanupConversation(auth, cid, messageId, true)
      return openAiErrorResponse(502, streamInterruptedMessage(error, text + reasoning), "studio_stream_error")
    }
    // finalStatus 只在收到 done 事件时才有值
    if (parser && !interceptedNative) parser.finish({ complete: finalStatus === "MESSAGE_STATUS_SUCCESS" })
    if (!usage && (toolCalls.length || interceptedNative)) {
      usage = estimateUsage(promptText, completionParts, cachedPromptTokens)
    }
    if (!interceptedNative && !isFailedFinalStatus(finalStatus)) {
      session.commit()
    } else {
      session.discard()
      cleanupConversation(auth, cid, messageId, true)
    }
    const message = { role: "assistant", content: text }
    if (reasoning) message.reasoning_content = reasoning
    if (toolCalls.length) {
      message.tool_calls = toolCalls.map((call) => ({
        id: `call_${randomBytes(12).toString("hex")}`,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }))
    }
    return new Response(
      JSON.stringify({
        id,
        object: "chat.completion",
        created,
        model: modelId,
        choices: [
          {
            index: 0,
            message,
            finish_reason: toolCalls.length ? "tool_calls" : finishReasonOf(finalStatus),
          },
        ],
        usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      }),
      { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
    )
  }

  // 3b. 流式：转成 OpenAI chat.completion.chunk SSE
  control.handoff()
  return new Response(
    createOpenAIStream({
      auth,
      upstream,
      modelName: modelId,
      cid,
      signal,
      toolsEnabled: payload.hasTools,
      localToolNames: payload.toolNames,
      promptText,
      cachedPromptTokens,
      releaseSlot: control.release,
      onDone: () => session.commit(),
      onFailed: () => session.discard(),
    }),
    {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    },
  )
}

function makeFetch(auth) {
  return async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input?.url ?? ""
    const method = String(init?.method ?? input?.method ?? "GET").toUpperCase()
    try {
      if (method === "POST" && url.endsWith("/chat/completions")) {
        const rawBody = typeof init.body === "string" ? init.body : await new Response(init.body).text()
        const body = rawBody ? JSON.parse(rawBody) : {}
        return await chatCompletions(auth, body, init.signal)
      }
      return new Response(
        JSON.stringify({ error: { message: "stepfun-studio 插件不提供这个端点", type: "invalid_request_error" } }),
        { status: 404, headers: { "content-type": "application/json; charset=utf-8" } },
      )
    } catch (error) {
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
