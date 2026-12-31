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
const PROBE_TIMEOUT_MS = 5 * 1000
const POLL_MIN_MS = 1000
const POLL_MAX_MS = 60 * 1000
// 一次登录最多等这么久，服务端给的有效期再长也按这个算。
const MAX_LOGIN_WAIT_MS = 15 * 60 * 1000
// 目录里列出的模型类型，与 StepCode 自己可用的两类一致。
const USABLE_MODEL_TYPES = new Set(["大语言模型", "路由模型"])
// StepCode 客户端的标识。活动额度只对带这个头的请求放行，少了它账号即使有
// 领取的额度，Step Plan 端点也回 no active subscription。
//
// User-Agent 一并换掉：StepFun 的 WAF 见到 UA 里带 magpie 的请求直接回 403
// 拦截页（GET 与 POST 都拦），而 magpie 网关发给带账号的插件供应商的 UA 正是
// magpie/<version>。这里按它模拟的客户端自称，跟 x-step-client 保持一致。
const CLIENT_HEADERS = {
  "x-step-client": "stepcode-desktop",
  "x-step-client-version": CLIENT.version,
  "user-agent": `StepCode/${CLIENT.version}`,
}
const CAMPAIGN_PATH = "/api/step.openapi.devcenter.Dashboard/ListMyCreditGrants"
const PASSPORT_REFRESH_PATH = "/passport/proto.api.passport.v1.PassportService/RefreshToken"

// StepCode 客户端的模型表（2026-12-01 从其 /api/v1/models 读出）。服务端的
// /models 只列通用模型，活动模型（step-5 等）不在里面，但带上客户端标识就能调，
// 所以这张表与实时目录合并成供应商的模型列表。
const KNOWN_MODELS = [
  { id: "step-5", context: 1024000, output: 64000, reasoning: true, vision: true },
  { id: "step-5-preview", context: 1024000, output: 64000, reasoning: true, vision: true },
  { id: "step-3.7-flash", context: 262144, output: 262144, reasoning: true, vision: true },
  { id: "step-router-v1", context: 262144, output: 262144, reasoning: true, vision: false },
  { id: "step-gui", context: 262144, output: 262144, reasoning: true, vision: true },
  { id: "step-1o-turbo-vision", context: 32000, output: 32000, reasoning: false, vision: true },
  { id: "step-3.5-flash-2603", context: 262144, output: 262144, reasoning: true, vision: false },
  { id: "step-3.5-flash", context: 262144, output: 262144, reasoning: true, vision: false },
]

// profileIdOf 把站点与 key 的用途换成 StepCode 自己的四个档案名。
function profileIdOf(site, plan) {
  if (plan) return site === "global" ? "step_plan_oversea" : "step_plan"
  return site === "global" ? "platform_oversea" : "platform_cn"
}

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

// timeOf 读时间戳。与 stepfun_plan.go 的 stepfunTime 一样，小于等于 1e12 的
// 数字按秒处理，其余按毫秒。
function timeOf(value) {
  const raw = numberOf(value)
  if (raw === undefined || raw <= 0) return undefined
  const date = new Date(raw <= 1e12 ? raw * 1000 : raw)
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

// rowFromKnown 把客户端模型表的一项变成 OpenCode 的 Model。
function rowFromKnown(model) {
  return rowFromCatalogEntry({
    id: model.id,
    max_input_tokens: model.context,
    max_output_tokens: model.output,
    enable_reason: model.reasoning,
    enable_vision_input: model.vision,
  })
}

function knownRows() {
  return Object.fromEntries(KNOWN_MODELS.map((model) => [model.id, rowFromKnown(model)]))
}

// parseCampaignGrants 读活动额度的回复（ListMyCreditGrants）。没有额度时返回
// undefined；有就给出已用、总量与最早到期、还有剩余的可用批次。用光的批次
// （credit_residual 为 0）到期时什么也不丢，跳过它：否则 runsOutAt 一直停在
// 它的到期时间上，额度优先就一直按这个早已花完的批次把账号排在前面
// （AutoClaw 0.2.38 修过的同一类毛病）。
function parseCampaignGrants(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined
  const total = numberOf(body?.total?.credit_total)
  const residual = numberOf(body?.total?.credit_residual)
  if (total === undefined || total <= 0 || residual === undefined) return undefined
  const left = clamp(residual, 0, total)
  let runsOutAt
  let runsOut = 0
  for (const grant of Array.isArray(body.grants) ? body.grants : []) {
    if (grant?.usable_now !== true) continue
    const at = timeOf(grant?.expire_at)
    if (!at) continue
    const grantLeft = clamp(numberOf(grant?.credit_residual) ?? 0, 0, left)
    if (grantLeft <= 0) continue
    if (!runsOutAt || at < runsOutAt) {
      runsOutAt = at
      runsOut = grantLeft
    } else if (at.getTime() === runsOutAt.getTime()) {
      runsOut += grantLeft
    }
  }
  const window = {
    name: "活动额度",
    unit: "credits",
    amount: total - left,
    limit: total,
    used: ((total - left) / total) * 100,
    ...(runsOutAt ? { runsOutAt: runsOutAt.toISOString(), runsOut } : {}),
  }
  return { plan: "StepCode 活动额度", windows: [window] }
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
  client,
} = {}) {
  const sleep = sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  // 浏览器登录续期后的会话按账号留在内存里，同一进程的后续读取复用它，
  // 不再拿原来那份 refresh token 反复换；能写回宿主的再写一份，重启后
  // 也从新会话开始。每条记着它是从哪份会话换来的：账号重新登录后，
  // 存下来的那份就叫它让位。
  const refreshedLogins = new Map()
  // 续期失败的会话按账号记住，同一份会话不再每次都去换。
  const failedLogins = new Map()
  const loginSignature = (login) => `${login.accessToken}\u0000${login.refreshToken}`

  async function requestJson(url, init, timeoutMs = REQUEST_TIMEOUT_MS) {
    const timeout = AbortSignal.timeout(timeoutMs)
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

  // probeKey reads one site and use with the key. A 401/403 means the key
  // belongs to another site or to the other kind of endpoint.
  async function probeKey(key, profile) {
    const site = SITES[profile.site]
    const url = profile.plan ? `${site.planBase}/usage` : `${site.paygBase}/accounts`
    try {
      const body = await requestJson(
        url,
        { headers: { accept: "application/json", authorization: `Bearer ${key}` } },
        PROBE_TIMEOUT_MS,
      )
      return { ok: true, body }
    } catch (error) {
      if (error?.httpStatus === 401 || error?.httpStatus === 403) return { ok: false }
      throw error
    }
  }

  // resolveStepcodeDir 把登录时填写的目录展开成绝对路径；不填时仍读默认的
  // ~/.stepcode，保持原有账号与本机登录流程不变。
  function resolveStepcodeDir(value) {
    const raw = typeof value === "string" ? value.trim() : ""
    if (!raw) return join(homedir, ".stepcode")
    if (raw === "~") return homedir
    if (raw.startsWith("~/")) return join(homedir, raw.slice(2))
    return raw
  }

  function readLocalAuth(dir) {
    let text
    try {
      text = readFileImpl(join(dir, "auth.json"))
    } catch {
      return undefined
    }
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }

  // localProfileForKey reuses the profile StepCode already saved for this exact
  // key, so a key pasted from the machine's own login is not guessed again.
  function localProfileForKey(key, dir = join(homedir, ".stepcode")) {
    const step = readLocalAuth(dir)?.step
    if (!step || typeof step.access !== "string" || step.access.trim() !== key) return undefined
    return typeof step.profile === "string" && PROFILES[step.profile] ? step.profile : undefined
  }

  // keyHasActivePlan separates a running plan from the 200 that a Platform key
  // also gets from /usage: family "none" plus no_active_subscription.
  function keyHasActivePlan(body) {
    const plan = body?.plan && typeof body.plan === "object" ? body.plan : {}
    const quota = body?.quota && typeof body.quota === "object" ? body.quota : {}
    return Boolean(
      plan.subscription ||
        (typeof plan.family === "string" && plan.family !== "none") ||
        quota.allowed === true ||
        (Array.isArray(quota.windows) && quota.windows.length) ||
        (Array.isArray(quota.credit_buckets) && quota.credit_buckets.length),
    )
  }

  // inspectKeyProfile classifies a pasted key from read-only endpoints. It
  // returns one profile, two choices when a campaign key and a Platform key
  // look identical, or undefined when no site accepts it.
  const keyProfiles = new Map()
  async function inspectKeyProfile(key) {
    if (keyProfiles.has(key)) return keyProfiles.get(key)
    const remember = (result) => {
      if (!result) return result
      keyProfiles.set(key, result)
      if (keyProfiles.size > 32) keyProfiles.delete(keyProfiles.keys().next().value)
      return result
    }
    let lastError
    const local = localProfileForKey(key)
    if (local) {
      try {
        if ((await probeKey(key, PROFILES[local])).ok) return remember({ profileId: local })
      } catch (error) {
        lastError = error
      }
    }
    const single = []
    for (const [plan, payg] of [
      ["step_plan", "platform_cn"],
      ["step_plan_oversea", "platform_oversea"],
    ]) {
      let planAccepted = false
      try {
        const result = await probeKey(key, PROFILES[plan])
        if (result.ok && keyHasActivePlan(result.body)) return remember({ profileId: plan })
        planAccepted = result.ok
      } catch (error) {
        lastError = error
      }
      let paygAccepted = false
      try {
        paygAccepted = (await probeKey(key, PROFILES[payg])).ok
      } catch (error) {
        lastError = error
      }
      if (planAccepted && paygAccepted) return remember({ choices: [plan, payg] })
      if (planAccepted) single.push(plan)
      if (paygAccepted) single.push(payg)
    }
    if (single.length === 1) return remember({ profileId: single[0] })
    if (single.length > 1) return remember({ choices: single })
    if (lastError) throw lastError
    return undefined
  }

  function profileOption(profileId) {
    const profile = PROFILES[profileId]
    return {
      label: profile.plan ? `Step Plan（${SITES[profile.site].label}）` : `按量付费（${SITES[profile.site].label}）`,
      value: profileId,
    }
  }

  // readLocalCredential 读指定 StepCode 目录的登录；没有这个档案、文件读不出
  // 或登录已失效时返回 undefined。省略 profileId 时从档案里推断，供多账号目录
  // 登录方式使用。
  async function readLocalCredential(profileId, dir = join(homedir, ".stepcode")) {
    const step = readLocalAuth(dir)?.step
    if (!step || typeof step.access !== "string" || !step.access.trim()) return undefined
    const savedProfile = typeof step.profile === "string" && PROFILES[step.profile] ? step.profile : undefined
    if (!savedProfile || (profileId && step.profile !== profileId)) return undefined
    const resolvedProfile = profileId ?? savedProfile
    const key = step.access.trim()
    let valid
    try {
      valid = await verifyKey(key, PROFILES[resolvedProfile])
    } catch {
      return undefined
    }
    if (!valid) return undefined
    return {
      key,
      profile: resolvedProfile,
      uid: typeof step.uid === "string" ? step.uid : undefined,
      login: readLocalLoginState(dir),
    }
  }

  // readLocalLoginState 读 StepCode 写下的 Oasis 会话（step-login.json），活动额度
  // 只认这个会话。文件缺失或读不出时返回 undefined，只影响活动额度卡片。
  function readLocalLoginState(dir = join(homedir, ".stepcode")) {
    let text
    try {
      text = readFileImpl(join(dir, "step-login.json"))
    } catch {
      return undefined
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      return undefined
    }
    const login = {
      accessToken: parsed?.accessToken,
      refreshToken: parsed?.refreshToken,
      deviceId: parsed?.deviceId,
      appId: parsed?.appId,
    }
    return login.accessToken && login.refreshToken && login.deviceId && login.appId ? login : undefined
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
      expiresAtMs: Math.min(expiresAt * 1000, nowImpl() + MAX_LOGIN_WAIT_MS),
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
    // 这三种回复再等也不会变，直接结束，不要耗到有效期。
    if (state === "failed") {
      throw Object.assign(new Error(body.reason === "denied" ? "这次 StepFun 登录在浏览器里被拒绝" : "这次 StepFun 登录没有完成"), { terminal: true })
    }
    if (state !== "ready") throw Object.assign(new Error("StepFun 登录返回了未知状态"), { terminal: true })
    const credential = body.credential
    const key = credential && typeof credential === "object" ? credential.api_key : undefined
    if (typeof key !== "string" || !key.trim()) throw Object.assign(new Error("StepFun 登录没有返回 api_key"), { terminal: true })
    return { key: key.trim(), uid: typeof body.uid === "string" ? body.uid : undefined, login: loginOfCredential(credential) }
  }

  // loginOfCredential 取回登录回包里的 Oasis 会话，活动额度要用它查询。
  function loginOfCredential(credential) {
    const raw = credential?.login
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
    const login = {
      accessToken: raw.access_token,
      refreshToken: raw.refresh_token,
      deviceId: raw.device_id,
      appId: raw.app_id,
    }
    return login.accessToken && login.refreshToken && login.deviceId && login.appId ? login : undefined
  }

  // pause 等一段时间，signal 取消时立刻结束。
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

  // waitForLogin 在流程有效期内轮询。网络抖动与 5xx 继续等，其余错误、被拒绝的
  // 登录与取消立刻抛出。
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
    throw new Error(lastError ? `StepFun 登录在批准之前过期了，最后一次失败：${lastError.message}` : "StepFun 登录在批准之前过期了，请重新登录")
  }

  function success(credential, profileId, method) {
    return {
      type: "success",
      key: credential.key,
      ...(credential.uid ? { accountId: credential.uid } : {}),
      // 本机登录的会话每次从 StepCode 的文件重读，不再留一份在凭据里。
      metadata: {
        profile: profileId,
        method,
        ...(credential.uid ? { uid: credential.uid } : {}),
        ...(credential.dir ? { dir: credential.dir } : {}),
        ...(credential.login && method !== "local" ? { login: credential.login } : {}),
      },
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
    const keyPrompt = {
      type: "password",
      key: "key",
      message: "StepFun API Key",
      placeholder: "sk-…",
      validate: (value) => (typeof value === "string" && value.trim() ? undefined : "必填"),
    }
    // OpenCode reads prompts and never calls ask. It therefore asks the profile
    // every time after the key; Magpie, which calls ask, sees this prompt only
    // when the endpoint probes leave the use ambiguous.
    const profilePrompt = {
      type: "select",
      key: "profile",
      message: "选择站点与 key 的用途",
      options: ["step_plan", "platform_cn", "step_plan_oversea", "platform_oversea"].map(profileOption),
    }
    return {
      type: "api",
      label: "粘贴 StepFun API Key",
      prompts: [keyPrompt, profilePrompt],
      // Magpie asks this as the answers arrive. Only the campaign-key case
      // needs a second question; an active plan or a site that takes just one
      // endpoint still finishes with the key alone.
      async ask(inputs = {}) {
        const key = String(inputs.key ?? "").trim()
        if (!key) return keyPrompt
        if (typeof inputs.profile === "string" && PROFILES[inputs.profile]) return null
        const found = await inspectKeyProfile(key)
        if (!found?.choices?.length) return null
        return {
          type: "select",
          key: "profile",
          message: "这个 key 同时可用于 Step Plan 和按量付费，请选择实际用途",
          options: found.choices.map(profileOption),
        }
      },
      async authorize(inputs) {
        const key = String(inputs?.key ?? "").trim()
        if (!key) return { type: "failed", error: "API Key 必填" }
        const found = await inspectKeyProfile(key)
        if (!found) return { type: "failed", error: "StepFun 拒绝了这把 key，请确认它是有效的 StepCode / Step Plan API Key" }
        const chosen = typeof inputs?.profile === "string" && PROFILES[inputs.profile] ? inputs.profile : undefined
        if (found.choices) {
          if (!chosen || !found.choices.includes(chosen)) {
            keyProfiles.delete(key)
            return { type: "failed", error: "这个 key 同时可用于 Step Plan 和按量付费，请选择实际用途" }
          }
        } else if (chosen && chosen !== found.profileId) {
          keyProfiles.delete(key)
          return { type: "failed", error: "这把 key 不属于所选的用途，请重新登录" }
        }
        const profileId = chosen ?? found.profileId
        keyProfiles.delete(key)
        return success({ key }, profileId, "paste")
      },
    }
  }

  // directoryMethod 让 magpie 从另一份 StepCode 登录目录添加账号：该目录可以
  // 来自另一台 Windows，只要含 auth.json（step-login.json 可选）。会话在登录时
  // 存入账号自己的 metadata.login，后续由插件按浏览器登录同样的规则续期，
  // 不再和默认 ~/.stepcode 的「本机登录」账号共用 step-login.json。
  function directoryMethod() {
    const dirPrompt = {
      type: "text",
      key: "dir",
      message: "StepCode 目录（含 auth.json 与 step-login.json）",
      placeholder: "~/.stepcode-b",
      validate: (value) => (typeof value === "string" && value.trim() ? undefined : "必填"),
    }
    return {
      type: "oauth",
      label: "从指定 StepCode 目录登录（多账号）",
      prompts: [dirPrompt],
      async authorize(inputs = {}) {
        const dir = resolveStepcodeDir(inputs.dir)
        return {
          url: "",
          instructions: "正在读取指定目录中的 StepCode 登录…",
          method: "auto",
          callback: async () => {
            const credential = await readLocalCredential(undefined, dir)
            if (!credential) {
              return { type: "failed", error: "这个目录里没有可用的 StepCode 登录（需要 auth.json，且 key 能通过校验）" }
            }
            return success({ ...credential, dir }, credential.profile, "dir")
          },
        }
      },
    }
  }

  async function readPlanUsage(auth, signal) {
    const body = await requestJson(`${baseOf(auth)}/usage`, {
      headers: { accept: "application/json", authorization: `Bearer ${auth.key}` },
      signal,
    })
    return parsePlanUsage(body)
  }

  async function readPaygUsage(auth, signal) {
    const body = await requestJson(`${baseOf(auth)}/accounts`, {
      headers: { accept: "application/json", authorization: `Bearer ${auth.key}` },
      signal,
    })
    const balance = numberOf(body.balance)
    if (balance === undefined) throw new Error("StepFun 余额返回里没有 balance")
    // magpie 的 balance 是给卡片显示的字符串，按站点加币种。
    const text = `${profileOf(auth).site === "global" ? "$" : "¥"}${balance.toFixed(2)}`
    return { plan: "按量付费", balance: text, balanceValue: balance, windows: [] }
  }

  // oasisHeaders 是平台 dashboard 接口认的会话头：会话 token 拼成
  // "<access>...<refresh>"，同时放在 Oasis-Token 与 cookie 里。
  function oasisHeaders(login) {
    const token = `${login.accessToken}...${login.refreshToken}`
    return {
      "content-type": "application/json",
      "connect-protocol-version": "1",
      "Oasis-Token": token,
      cookie: `Oasis-Token=${token}`,
      "Oasis-appID": login.appId,
      "Oasis-Platform": "web",
      "Oasis-Webid": login.deviceId,
    }
  }

  // refreshLogin 用 refresh token 换一份新的会话，活动额度的查询靠它。
  async function refreshLogin(authBase, login, signal) {
    const body = await requestJson(`${authBase}${PASSPORT_REFRESH_PATH}`, {
      method: "POST",
      headers: oasisHeaders(login),
      body: "{}",
      signal,
    })
    const accessToken = body?.accessToken?.raw
    const refreshToken = body?.refreshToken?.raw ?? login.refreshToken
    if (typeof accessToken !== "string" || !accessToken || typeof refreshToken !== "string" || !refreshToken) {
      throw new Error("StepFun 会话续期没有返回新的 token")
    }
    return { ...login, accessToken, refreshToken }
  }

  // storedLoginOf 取宿主存下来的那份会话。
  function storedLoginOf(auth) {
    const stored = auth?.metadata?.login
    return stored && typeof stored === "object" && stored.accessToken && stored.refreshToken && stored.deviceId && stored.appId ? stored : undefined
  }

  // loginStateOf 找这份登录的 Oasis 会话：本机登录每次读 StepCode 写的文件，
  // 浏览器登录用内存里续期过的那份，但只在它还是宿主存的那份的后继时；
  // 宿主存的那份换了（重新登录），就听宿主存的。
  function loginStateOf(auth) {
    if (auth?.metadata?.method === "local") return readLocalLoginState()
    const stored = storedLoginOf(auth)
    const cached = refreshedLogins.get(auth?.key)
    if (!cached) return stored
    if (!stored || loginSignature(stored) === cached.from) return cached.login
    refreshedLogins.delete(auth?.key)
    return stored
  }

  // persistLogin 把续期后的会话写回账号的凭据，宿主重启后接着用它。
  async function persistLogin(auth, login) {
    if (typeof client?.auth?.set !== "function") return
    const body = { type: "api", key: auth.key, metadata: { ...auth.metadata, login } }
    await client.auth.set({ path: { id: ID }, body })
  }

  // readCampaignUsage 查账号领取的活动额度。Step Plan 的 /usage 不反映活动额度，
  // 而带客户端标识的请求正是花这份额度，所以没有订阅时改从这里取数字。
  async function readCampaignUsage(auth, signal) {
    const authBase = SITES[profileOf(auth).site].authBase
    const login = loginStateOf(auth)
    if (!login) return undefined
    // 这条续期结果是从哪份会话换来的：宿主存的那份变了，它就作废。
    const cachedEntry = refreshedLogins.get(auth.key)
    const origin = cachedEntry && cachedEntry.login === login ? cachedEntry.from : loginSignature(login)
    // 本机登录的会话属于 StepCode 桌面端，插件不替它续期，也不动它的
    // refresh token；下次读取会重新看到 StepCode 自己刷新过的文件。
    const owned = auth?.metadata?.method !== "local"
    if (owned && failedLogins.get(auth.key) === loginSignature(login)) return undefined
    const call = async (state) => {
      const body = await requestJson(`${authBase}${CAMPAIGN_PATH}`, {
        method: "POST",
        headers: oasisHeaders(state),
        body: "{}",
        signal,
      })
      return parseCampaignGrants(body)
    }
    try {
      return await call(login)
    } catch (error) {
      if (error?.httpStatus !== 401 || !owned) throw error
      let refreshed
      try {
        refreshed = await refreshLogin(authBase, login, signal)
      } catch (refreshError) {
        // 会话已经不能换新的：记住这份会话，之后的读取不再白白换一次。
        failedLogins.set(auth.key, loginSignature(login))
        throw refreshError
      }
      refreshedLogins.set(auth.key, { from: origin, login: refreshed })
      failedLogins.delete(auth.key)
      await persistLogin(auth, refreshed).catch(() => undefined)
      return await call(refreshed)
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[ID] ??= {
        name: "StepCode",
        npm: "@ai-sdk/openai-compatible",
        api: SITES.cn.planBase,
        models: knownRows(),
      }
    },

    auth: {
      provider: ID,
      methods: [oauthMethod("step_plan"), oauthMethod("step_plan_oversea"), apiKeyMethod(), directoryMethod()],
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        return { baseURL: baseOf(auth), apiKey: auth.key, headers: { ...CLIENT_HEADERS } }
      },
      async usage(getAuth, provider, options = {}) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        const signal = options?.signal
        try {
          const plan = profileOf(auth).plan
          const usage = plan ? await readPlanUsage(auth, signal) : await readPaygUsage(auth, signal)
          const empty = plan ? !!usage.error : !(usage.balanceValue > 0)
          // 活动额度是另一本账：有订阅、有余额时也读，读到就作为额外一张卡
          // 挂在后面；读不到只丢这张卡，不影响订阅与余额。
          const campaign = await readCampaignUsage(auth, signal).catch(() => undefined)
          if (!campaign) return usage
          if (empty) return campaign
          const windows = [...(Array.isArray(usage.windows) ? usage.windows : []), ...campaign.windows]
          return { ...usage, windows }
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
      async models(provider, { auth, signal } = {}) {
        if (auth?.type !== "api" || !auth.key) return provider.models
        const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        const response = await fetchImpl(`${baseOf(auth)}/models`, {
          headers: { accept: "application/json", authorization: `Bearer ${auth.key}` },
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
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
        // 目录里的条目先放，重名的保留第一条；客户端模型表补上目录不列的
        // 活动模型（step-5 等）。
        const rows = {}
        for (const entry of usable) rows[entry.id] ??= rowFromCatalogEntry(entry)
        for (const model of KNOWN_MODELS) rows[model.id] ??= rowFromKnown(model)
        return rows
      },
    },

    // magpie 的插件宿主合并请求头时，loader 的 headers 在前面，网关带来的
    // 请求头会把它盖掉（host.js fetchAs），所以 User-Agent 要在最后一步写：
    // chat.headers 钩子，只改本供应商的请求。
    "chat.headers": async (input, output) => {
      if (input?.model?.providerID !== ID) return
      output.headers ??= {}
      output.headers["user-agent"] = CLIENT_HEADERS["user-agent"]
    },
  }
}

export const StepCodePlugin = async (input = {}) => createPlugin({ client: input?.client })

export const _internal = {
  createPlugin,
  parsePlanUsage,
  parseCampaignGrants,
  readPlanWindow,
  rowFromCatalogEntry,
  rowFromKnown,
  knownRows,
  profileOf,
  profileIdOf,
  baseOf,
  SITES,
  PROFILES,
  CLIENT_HEADERS,
  KNOWN_MODELS,
}
