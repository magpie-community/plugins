// StepCode（阶跃星辰 StepCode）for OpenCode and magpie.
//
// StepCode 登录后把凭据写在本机 ~/.stepcode/auth.json：
//   { "step": { "type": "oauth", "access": "…", "profile": "step_plan", "uid": "…" } }
// access 是一把 Step Plan 的 key，模型请求把它放在 Authorization: Bearer。
// 插件先读这份登录，读不到再走 StepCode 自己的 cli-login：
//   建流程  POST <platform>/api/stdhttp/v1/cli-login/init
//           Authorization: Bearer <32 字节随机数>，body {profile, origin, client}
//   授权页  GET  <platform>/cli-login-remote?flow_id=…
//   取凭据  GET  <platform>/api/stdhttp/v1/cli-login/poll/<flow_id>
//           pending / failed / ready；ready 带 credential.api_key 与 uid
//
// 站点与 key 的用途：
//   国内站  platform.stepfun.com  + api.stepfun.com
//   国际站  platform.stepfun.ai   + api.stepfun.ai
//   Step Plan  key 走 /step_plan/v1，按量付费 key 走 /v1。
//
// 用量：
//   Step Plan   GET <api>/step_plan/v1/usage   计划名、到期时间、5 小时 / 7 天窗口、积分桶
//   按量付费    GET <api>/v1/accounts          余额
// usage 的字段与语义按 magpie 内置 StepFun 供应商的读法实现
// （internal/provider/stepfun_plan.go 的同名字段），积分桶合成一个 Credits 窗口。

import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { homedir as osHomedir } from "node:os"
import { join } from "node:path"

const ID = "stepcode"

const SITES = {
  cn: {
    authBase: "https://platform.stepfun.com",
    planBase: "https://api.stepfun.com/step_plan/v1",
    paygBase: "https://api.stepfun.com/v1",
    label: "国内站",
  },
  global: {
    authBase: "https://platform.stepfun.ai",
    planBase: "https://api.stepfun.ai/step_plan/v1",
    paygBase: "https://api.stepfun.ai/v1",
    label: "国际站",
  },
}

// StepCode 自己的登录档案，cli-login 的 profile 与 auth.json 的 profile 用同一组值。
const PROFILES = {
  step_plan: { site: "cn", plan: true },
  step_plan_oversea: { site: "global", plan: true },
  platform_cn: { site: "cn", plan: false },
  platform_oversea: { site: "global", plan: false },
}

const LOGIN_PATH = "/api/stdhttp/v1/cli-login"
const AUTHORIZE_PATH = "/cli-login-remote"
const CLIENT = { name: "stepcode", version: "1.0.1", platform: `${process.platform}-${process.arch}` }
const REQUEST_TIMEOUT_MS = 15 * 1000
const POLL_MIN_MS = 1000
const POLL_MAX_MS = 60 * 1000
// 目录里列出的模型类型，与 StepCode 自己可用的两类一致。
const USABLE_MODEL_TYPES = new Set(["大语言模型", "路由模型"])

// 登录前展示的模型表，数值取自 StepCode 的供应商预设；登录后 provider.models
// 用实时目录替换整张表。
const BOOTSTRAP = [
  { id: "step-5-preview", context: 1000000, output: 65536, reasoning: true, vision: true },
  { id: "step-3.7-flash", context: 256000, output: 256000, reasoning: true, vision: true },
  { id: "step-3.5-flash-2603", context: 256000, output: 256000, reasoning: true, vision: false },
  { id: "step-3.5-flash", context: 256000, output: 256000, reasoning: true, vision: false },
]

function profileOf(auth) {
  const name = auth?.metadata?.profile
  return typeof name === "string" && PROFILES[name] ? PROFILES[name] : PROFILES.step_plan
}

function baseOf(auth) {
  const profile = profileOf(auth)
  return profile.plan ? SITES[profile.site].planBase : SITES[profile.site].paygBase
}

function numberOf(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value !== "string" || !value.trim()) return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function timeOf(value) {
  const ms = numberOf(value)
  if (ms === undefined || ms <= 0) return undefined
  const date = new Date(ms)
  return Number.isFinite(date.getTime()) ? date : undefined
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value))
}

// rowFromCatalogEntry 把 /models 的一项变成 OpenCode 的 Model。
function rowFromCatalogEntry(entry) {
  const vision = entry?.enable_vision_input === true
  const reasoning = entry?.enable_reason === true
  return {
    id: entry.id,
    name: entry.id,
    limit: {
      context: numberOf(entry.max_input_tokens) ?? 0,
      output: numberOf(entry.max_output_tokens) ?? 0,
    },
    reasoning,
    tool_call: true,
    modalities: { input: vision ? ["text", "image"] : ["text"], output: ["text"] },
    capabilities: {
      reasoning,
      toolcall: true,
      attachment: vision,
      input: { text: true, image: vision },
      output: { text: true },
    },
  }
}

function bootstrapRows() {
  return Object.fromEntries(
    BOOTSTRAP.map((model) => [
      model.id,
      rowFromCatalogEntry({
        id: model.id,
        max_input_tokens: model.context,
        max_output_tokens: model.output,
        enable_reason: model.reasoning,
        enable_vision_input: model.vision,
      }),
    ]),
  )
}

// readPlanWindow 读 quota.windows 的一项：文档没写死字段，按积分桶的写法读
// used_percent 或 total/remaining，重置时间读 resets_at_ms，跨度按名字或自带时长。
function readPlanWindow(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  let used
  const percent = numberOf(raw.used_percent)
  if (percent !== undefined) {
    used = clamp(percent, 0, 100)
  } else {
    const total = numberOf(raw.total)
    const remaining = numberOf(raw.remaining)
    if (total === undefined || remaining === undefined || total <= 0) return undefined
    used = clamp(((total - remaining) / total) * 100, 0, 100)
  }
  const window = { used }
  const reset = timeOf(raw.resets_at_ms)
  if (reset) window.resetsAt = reset.toISOString()
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : typeof raw.type === "string" ? raw.type : ""
  const key = name.toLowerCase().replace(/[-\s]/g, "_")
  if (key.includes("five_hour") || key.includes("5_hour") || key === "5h") {
    window.name = "5 hours"
    window.span = 5 * 3600
  } else if (key.includes("week") || key === "7d") {
    window.name = "7 days"
    window.span = 7 * 24 * 3600
  } else {
    window.name = name || "Window"
    for (const [field, unit] of [
      ["window_ms", 1 / 1000],
      ["duration_ms", 1 / 1000],
      ["window_seconds", 1],
      ["duration_seconds", 1],
    ]) {
      const span = numberOf(raw[field])
      if (span !== undefined && span > 0) {
        window.span = span * unit
        break
      }
    }
  }
  return window
}

// parsePlanUsage 读 GET step_plan/v1/usage 的回复。没有生效订阅时返回空对象，
// 与 magpie 内置供应商一样不画额度卡片；被拒绝时把原因放进 error。
function parsePlanUsage(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Step Plan 用量返回的不是 JSON 对象")
  const planRaw = body.plan && typeof body.plan === "object" ? body.plan : {}
  const quota = body.quota && typeof body.quota === "object" ? body.quota : {}
  const plan = typeof planRaw.name === "string" ? planRaw.name.trim() : ""
  const until = timeOf(planRaw.subscription?.expires_at_ms)
  const windows = []
  for (const raw of Array.isArray(quota.windows) ? quota.windows : []) {
    const window = readPlanWindow(raw)
    if (window) windows.push(window)
  }
  let total = 0
  let left = 0
  let counted = false
  let reset
  let runsOutAt
  let runsOut = 0
  for (const bucket of Array.isArray(quota.credit_buckets) ? quota.credit_buckets : []) {
    let bucketTotal = numberOf(bucket?.total)
    let bucketLeft = numberOf(bucket?.remaining)
    if (bucketTotal === undefined || bucketLeft === undefined) {
      const used = numberOf(bucket?.used_percent)
      if (used === undefined) continue
      bucketTotal = 100
      bucketLeft = 100 - clamp(used, 0, 100)
    }
    counted = true
    bucketLeft = clamp(bucketLeft, 0, bucketTotal)
    total += bucketTotal
    left += bucketLeft
    const bucketReset = timeOf(bucket?.resets_at_ms)
    if (bucketReset && (bucket?.type === "subscription" || !reset)) reset = bucketReset
    const expiresAt = timeOf(bucket?.expires_at_ms)
    if (expiresAt && bucketLeft > 0) {
      if (!runsOutAt || expiresAt < runsOutAt) {
        runsOutAt = expiresAt
        runsOut = bucketLeft
      } else if (expiresAt.getTime() === runsOutAt.getTime()) {
        runsOut += bucketLeft
      }
    }
  }
  if (counted) {
    const window = { name: "Credits", unit: "credits", amount: total - left, limit: total, used: total > 0 ? ((total - left) / total) * 100 : 100 }
    if (reset) window.resetsAt = reset.toISOString()
    if (runsOutAt && (!reset || runsOutAt < reset)) {
      window.runsOutAt = runsOutAt.toISOString()
      window.runsOut = runsOut
    }
    windows.push(window)
  }
  const reason = typeof quota.reason === "string" ? quota.reason.trim() : ""
  if (!windows.length && (planRaw.family === "none" || reason === "no_active_subscription")) {
    return { plan: plan || "Step Plan", windows: [], error: "账号当前没有生效的 Step Plan 订阅" }
  }
  if (quota.allowed === false) {
    for (const window of windows) window.used = Math.max(window.used ?? 0, 100)
    if (!windows.length) {
      return { plan: plan || "Step Plan", windows: [], error: `StepFun 现在拒绝这个 Step Plan 的调用：${reason || "未给出原因"}` }
    }
  }
  return { plan: plan || "Step Plan", ...(until ? { until: until.toISOString() } : {}), windows }
}

function createPlugin({
  fetchImpl = globalThis.fetch,
  homedir = osHomedir(),
  readFileImpl = (file) => readFileSync(file, "utf8"),
  sleepImpl,
  nowImpl = () => Date.now(),
} = {}) {
  const sleep = sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))

  async function requestJson(url, init) {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    const response = await fetchImpl(url, { ...init, redirect: "error", signal })
    const text = await response.text()
    let body
    try {
      body = text.trim() ? JSON.parse(text) : undefined
    } catch {
      throw new Error(`StepFun 返回的不是 JSON（HTTP ${response.status}）`)
    }
    if (!response.ok) {
      const detail = body && typeof body === "object" && !Array.isArray(body) && typeof body.error?.message === "string" ? `：${body.error.message}` : ""
      throw Object.assign(new Error(`StepFun 请求失败（HTTP ${response.status}）${detail}`), { httpStatus: response.status })
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("StepFun 返回的不是 JSON 对象")
    return body
  }

  // verifyKey 用一次只读请求确认这把 key 能在对应站点与用途下使用。
  async function verifyKey(key, profile) {
    const site = SITES[profile.site]
    const url = profile.plan ? `${site.planBase}/usage` : `${site.paygBase}/accounts`
    const response = await fetchImpl(url, {
      headers: { accept: "application/json", authorization: `Bearer ${key}` },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (response.status === 401) return false
    if (!response.ok) throw new Error(`StepFun 拒绝了这次确认（HTTP ${response.status}）`)
    await response.text()
    return true
  }

  // readLocalCredential 读本机 StepCode 的登录；没有这个档案或登录已失效时返回
  // undefined，让调用方改走浏览器登录。
  async function readLocalCredential(profileId) {
    const file = join(homedir, ".stepcode", "auth.json")
    let text
    try {
      text = readFileImpl(file)
    } catch (error) {
      if (error?.code === "ENOENT") return undefined
      throw new Error(`读取本机 StepCode 登录失败：${error?.message ?? error}`)
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error(`本机 StepCode 登录文件不是 JSON：${file}`)
    }
    const step = parsed?.step
    if (!step || typeof step.access !== "string" || !step.access.trim()) return undefined
    if (step.profile !== profileId) return undefined
    const key = step.access.trim()
    if (!(await verifyKey(key, PROFILES[profileId]))) return undefined
    return { key, uid: typeof step.uid === "string" ? step.uid : undefined }
  }

  // initLogin 建一次 cli-login 流程，返回流程编号与授权页地址。
  async function initLogin(profileId, signal) {
    const profile = PROFILES[profileId]
    const site = SITES[profile.site]
    const pollToken = randomBytes(32).toString("hex")
    const body = await requestJson(`${site.authBase}${LOGIN_PATH}/init`, {
      method: "POST",
      headers: { accept: "application/json", authorization: `Bearer ${pollToken}`, "content-type": "application/json" },
      body: JSON.stringify({ profile: profileId, origin: site.authBase, client: CLIENT }),
      signal,
    })
    const flowId = typeof body.flow_id === "string" ? body.flow_id : ""
    if (!/^[A-Za-z0-9._-]{1,128}$/u.test(flowId)) throw new Error("StepFun 登录没有给出可用的流程编号")
    const intervalSec = numberOf(body.poll_interval_sec)
    if (intervalSec === undefined || intervalSec < 1) throw new Error("StepFun 登录没有给出轮询间隔")
    const expiresAt = numberOf(body.expires_at)
    if (expiresAt === undefined || expiresAt <= 0) throw new Error("StepFun 登录没有给出有效期")
    return {
      profileId,
      authBase: site.authBase,
      pollToken,
      flowId,
      intervalMs: clamp(intervalSec * 1000, POLL_MIN_MS, POLL_MAX_MS),
      expiresAtMs: expiresAt * 1000,
      authorizeUrl: `${site.authBase}${AUTHORIZE_PATH}?flow_id=${encodeURIComponent(flowId)}`,
    }
  }

  // pollLogin 问一次流程状态，ready 时带回 key。
  async function pollLogin(flow, signal) {
    const body = await requestJson(`${flow.authBase}${LOGIN_PATH}/poll/${encodeURIComponent(flow.flowId)}`, {
      headers: { accept: "application/json", authorization: `Bearer ${flow.pollToken}` },
      signal,
    })
    const state = body.state
    if (state === "pending") return undefined
    if (state === "failed") {
      throw new Error(body.reason === "denied" ? "这次 StepFun 登录在浏览器里被拒绝" : "这次 StepFun 登录没有完成")
    }
    if (state !== "ready") throw new Error("StepFun 登录返回了未知状态")
    const credential = body.credential
    const key = credential && typeof credential === "object" ? credential.api_key : undefined
    if (typeof key !== "string" || !key.trim()) throw new Error("StepFun 登录没有返回 api_key")
    return { key: key.trim(), uid: typeof body.uid === "string" ? body.uid : undefined }
  }

  // waitForLogin 在流程有效期内轮询。网络抖动与 5xx 继续等，协议错误、401 与
  // 被拒绝的登录直接抛出。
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
        const status = error?.httpStatus
        const retryable = status === undefined || status === 408 || status === 429 || status >= 500
        if (!retryable) throw error
        lastError = error
      }
      await sleep(flow.intervalMs)
    }
    throw new Error(lastError ? `StepFun 登录在批准之前过期了，最后一次失败：${lastError.message}` : "StepFun 登录在批准之前过期了，请重新登录")
  }

  function success(credential, profileId, method) {
    return {
      type: "success",
      key: credential.key,
      ...(credential.uid ? { accountId: credential.uid } : {}),
      metadata: { profile: profileId, method },
    }
  }

  function oauthMethod(profileId) {
    const profile = PROFILES[profileId]
    return {
      type: "oauth",
      label: `StepFun 账号登录（${SITES[profile.site].label}）`,
      async authorize(_inputs, context = {}) {
        const signal = context.signal
        const local = await readLocalCredential(profileId)
        if (local) {
          return {
            url: "",
            instructions: "已读取本机 StepCode 的登录。",
            method: "auto",
            callback: async () => success(local, profileId, "local"),
          }
        }
        const flow = await initLogin(profileId, signal)
        return {
          url: flow.authorizeUrl,
          instructions: "在浏览器里用 StepFun 账号登录并确认这次登录，插件会自动完成。",
          method: "auto",
          callback: async (_code, callbackContext = {}) => success(await waitForLogin(flow, callbackContext.signal ?? signal), profileId, "browser"),
        }
      },
    }
  }

  function apiKeyMethod() {
    return {
      type: "api",
      label: "粘贴 StepFun API Key",
      prompts: [
        {
          type: "select",
          key: "site",
          message: "站点",
          options: [
            { label: "国内站（platform.stepfun.com）", value: "cn" },
            { label: "国际站（platform.stepfun.ai）", value: "global" },
          ],
        },
        {
          type: "select",
          key: "plan",
          message: "Key 的类型",
          options: [
            { label: "Step Plan", value: "plan" },
            { label: "按量付费", value: "payg" },
          ],
        },
        {
          type: "password",
          key: "key",
          message: "StepFun API Key",
          validate: (value) => (typeof value === "string" && value.trim() ? undefined : "必填"),
        },
      ],
      async authorize(inputs) {
        const key = String(inputs?.key ?? "").trim()
        if (!key) return { type: "failed", error: "API Key 必填" }
        const site = inputs?.site === "global" ? "global" : "cn"
        const plan = inputs?.plan !== "payg"
        const profileId = `${plan ? "step_plan" : "platform"}_${site === "global" ? "oversea" : "cn"}`
        if (!(await verifyKey(key, PROFILES[profileId]))) {
          return { type: "failed", error: "StepFun 拒绝了这把 key，请确认站点、类型与 key 是否对应" }
        }
        return success({ key }, profileId, "paste")
      },
    }
  }

  async function readPlanUsage(auth) {
    const body = await requestJson(`${baseOf(auth)}/usage`, {
      headers: { accept: "application/json", authorization: `Bearer ${auth.key}` },
    })
    return parsePlanUsage(body)
  }

  async function readPaygUsage(auth) {
    const body = await requestJson(`${baseOf(auth)}/accounts`, {
      headers: { accept: "application/json", authorization: `Bearer ${auth.key}` },
    })
    const balance = numberOf(body.balance)
    if (balance === undefined) throw new Error("StepFun 余额返回里没有 balance")
    return { plan: "按量付费", balance, windows: [] }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[ID] ??= {
        name: "StepCode",
        npm: "@ai-sdk/openai-compatible",
        api: SITES.cn.planBase,
        models: bootstrapRows(),
      }
    },

    auth: {
      provider: ID,
      methods: [oauthMethod("step_plan"), oauthMethod("step_plan_oversea"), apiKeyMethod()],
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        return { baseURL: baseOf(auth), apiKey: auth.key }
      },
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        try {
          return profileOf(auth).plan ? await readPlanUsage(auth) : await readPaygUsage(auth)
        } catch (error) {
          if (error?.httpStatus === 401) {
            return { error: "StepFun 拒绝了这份凭据（HTTP 401），请重新登录", signIn: "expired", windows: [] }
          }
          return { error: error?.message ?? "StepFun 用量读取失败", windows: [] }
        }
      },
    },

    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        if (auth?.type !== "api" || !auth.key) return provider.models
        const response = await fetchImpl(`${baseOf(auth)}/models`, {
          headers: { accept: "application/json", authorization: `Bearer ${auth.key}` },
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        if (response.status === 401 || response.status === 403) {
          throw Object.assign(new Error("StepFun 拒绝了这份凭据，请重新登录 StepCode"), { signIn: "expired" })
        }
        if (!response.ok) throw new Error(`StepFun 模型目录读取失败（HTTP ${response.status}）`)
        let body
        try {
          body = await response.json()
        } catch {
          throw new Error("StepFun 模型目录不是有效 JSON")
        }
        const list = Array.isArray(body?.data) ? body.data.filter((entry) => entry && typeof entry.id === "string" && entry.id) : []
        if (!list.length) throw new Error("StepFun 模型目录为空")
        const typed = list.filter((entry) => typeof entry.model_type === "string")
        const usable = typed.length ? typed.filter((entry) => USABLE_MODEL_TYPES.has(entry.model_type)) : list
        if (!usable.length) throw new Error("StepFun 模型目录里没有可用的模型")
        const rows = {}
        for (const entry of usable) rows[entry.id] ??= rowFromCatalogEntry(entry)
        return rows
      },
    },
  }
}

export const StepCodePlugin = async () => createPlugin()

export const _internal = {
  createPlugin,
  parsePlanUsage,
  readPlanWindow,
  rowFromCatalogEntry,
  bootstrapRows,
  profileOf,
  baseOf,
  SITES,
  PROFILES,
}
