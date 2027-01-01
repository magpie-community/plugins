// AStudio（科大讯飞 Astron Studio 桌面端）for OpenCode and magpie.
//
// AStudio 桌面端登录后，把账号的模型凭据与会话写进它的数据目录（Windows 下
// 注册表 HKCU\Software\AStudioStorage 登记 DataRoot）：
//   <DataRoot>/userdata/astron-session.json        — modelBearerToken / token / uid
//   <DataRoot>/runtime/acode-home/config.toml      — [model_providers.astron-spark]
//       experimental_bearer_token = "…"（与 session 的 modelBearerToken 同源）
// 两套云端接口：
//   模型调用  POST https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1/responses
//             （OpenAI Responses 协议，Authorization: Bearer <modelBearerToken>，
//              与桌面端写进 acode 内核的 base_url/wire_api 完全一致）
//   模型目录  GET  https://astronstudio-api-volces-prod.xf-yun.com/api/v1/model-manager/models
//   账号面    https://agent.xfyun.cn/xingchen-studio/…（Cookie 会话鉴权）：
//             points/balance、membership/me、membership/plan-config、points/summary
//
// 三种登录方式：①浏览器登录（推荐，可多账号）——打开独立的浏览器登录页，
// 用户在里面登录后收割网页会话 Cookie（ssoSessionId + account_id 必需，token 有
// 则带上），再用桌面端启动时的同款 POST auth/bearer-token 换发模型凭据（JWT，
// 实测 3 年有效；换发后旧 token 仍可用），accountId 用账号 uid，同一账号的桌面端
// 与网页登录因此归到同一格；②读取桌面端登录态——直接从磁盘读桌面端会话
// （magpie 的 oauth 方式，读不到时给出官网链接并轮询，等用户装好登录）；
// ③粘贴 modelBearerToken。目录与思考档位按账号实时拉取（目录读取不计费）。
//
// AStudio 有「每日登录积分」：账号面 client-popups/pending 里的 DAILY_REWARD_DIALOG
// 是待领取的每日奖励（不是通知）。桌面端点「知道了」时发 POST
// client-popups/complete，服务端随后记一笔「每日登录赠送」GRANT 流水。
// auth.checkin 先读当日获得流水（points/details direction=CREDIT，与网页后台
// 「获得明细」同源）：已有 GRANT 行就 done、一个写请求都不发；没有才 complete
// 那一条每日奖励弹窗，再以流水认定结果。流水没出现就不算 done——宿主把 done
// 渲染成「今日已签到」，没发生的不能断言。

import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { homedir as osHomedir } from "node:os"
import * as browserDefault from "./browser.mjs"

const ID = "astudio"

// 云端地址（来自桌面端 resolveAstronRuntimeProfile 的 production 分支）。
const MODEL_GATEWAY_BASE = "https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1"
const MODEL_MANAGER_URL = "https://astronstudio-api-volces-prod.xf-yun.com/api/v1/model-manager/models"
// 桌面端 3.6.0 起（3.5.5 没有）每次换发/刷新模型凭据后都调这一步，把该 uid
// 迁到新计费：runtime profile 的 modelCredentialMigrationUrl（production）。
const BILLING_MIGRATION_URL = "https://astronstudio-api-volces-prod.xf-yun.com/billing-migration/api/migration/start"
const MIGRATION_TIMEOUT_MS = 5000
const STUDIO_API_BASE = "https://agent.xfyun.cn/xingchen-studio/"
// agent.xfyun.cn 的账号面接口要求桌面端身份：只带 Cookie 会被拒（code 11001001）。
// clientType 是必需头且校验合法枚举（21/22 通过、99/缺失被拒）；studioVersion 桌面端也带，实测值不参与校验。
const CLIENT_TYPE = process.platform === "darwin" ? "22" : "21"
const STUDIO_VERSION = "3.5.5"

// 读取桌面端登录态失败时展示的跳转页：AStudio 官网（含桌面端下载）。
const OFFICIAL_SITE = "https://agent.xfyun.cn/"
// 网页登录的落地页：登录后 web bundle 把 ssoSessionId/account_id/token 写进 Cookie。
const STUDIO_WEB_URL = "https://agent.xfyun.cn/studio-credits"
// 浏览器登录窗口的等待上限（宿主取消时也会提前 abort）。
const WEB_SIGNIN_WAIT_MS = 10 * 60 * 1000
// 等待「用户去装桌面端并登录」的窗口与轮询间隔。
const DESKTOP_POLL_MS = 2000
const DESKTOP_WAIT_MS = 5 * 60 * 1000
// complete 每日奖励弹窗后等入账：按状态轮询流水（出现即收工），次数有界，
// 不重复 complete。数次数而不是等墙钟，负载下不会假红。
const CHECKIN_LEDGER_POLL_MS = 800
const CHECKIN_LEDGER_POLLS = 4

const REGISTRY_KEY = "HKCU\\Software\\AStudioStorage"
const REGISTRY_PREFIXES = ["Production", "Canary", "Development"]

// 未登录/拿不到桌面端数据时的兜底目录（桌面端未在注册表登记时也可能落在这些位置）。
// 函数吃 homedir 参数（readDesktopCredential 注入，缺省回落真实家目录），测试可重定向。
const SESSION_FALLBACKS = [
  (home = osHomedir()) => join(home, ".acode", "acode", "userdata", "astron-session.json"),
]

const ACODE_CONFIG_FALLBACKS = [
  (home = osHomedir()) => join(home, ".acode", "acode", "config.toml"),
]

// 模型目录读不到时的启动表（2026-11-01 实测目录快照；models 钩子会用实时目录覆盖）。
const BOOTSTRAP = [
  { id: "astronclaw-auto", name: "Auto", context: 262144, output: 32768 },
  { id: "spark-x2.6", name: "Spark-X2.6", context: 262144, output: 32768, badge: "Preview" },
  { id: "spark-x2.6-4b", name: "Spark-X2.6-Lite", context: 1048576, output: 110000, free: true },
  { id: "spark-x2.5", name: "Spark-X2.5", context: 262144, output: 32768 },
  { id: "xopglm52", name: "GLM-5.2", context: 1048576, output: 32768 },
  { id: "xopdeepseekv4pro0813", name: "DeepSeek-V4-Pro", context: 1048576, output: 32768 },
  { id: "xopdsv4flash0731in", name: "DeepSeek-V4-Flash", context: 1048576, output: 32768 },
  // 与 EXTRA_CATALOG 同步：目录接口没上这个模型时，网络故障分支也要能列出来。
  { id: "xdeepseek-flash-in", name: "DeepSeek-V4.1-Flash", context: 1048576, output: 100000 },
  // 窗口与输出上限是暂定值（同族模型的数，plugins#2734），上游目录给出真值后改。
  { id: "zhipu/glm-5.4", name: "GLM-5.4", context: 1048576, output: 100000 },
  { id: "zhipu/glm-5.3", name: "GLM-5.3", context: 1048576, output: 100000 },
  { id: "zhipu/glm-5.3-flash", name: "GLM-5.3-Flash", context: 1048576, output: 100000 },
  { id: "moonshot/kimi-k2.8-preview", name: "Kimi-K2.8-Preview", context: 1048576, output: 100000 },
]

// 目录接口（model-manager/models）滞后于桌面端目录时，网关已接受、目录里还没露面的模型在
// 此补位。2026-11-13 实测：xdeepseek-flash-in 直调 /model-gateway/v1/responses 返 200，
// 同一时刻目录只给 7 个（桌面端自己的 catalog 已有 8 个）。上游补齐后删掉对应条目即可。
// 2026-12-19 实测（plugins#2734）：目录只给 6 个，桌面端列 11 个；智谱、月之暗面经
// AStudio 网关转发的 4 个第三方 id 直调网关都返 200，reasoning.effort 的 none/high/max
// 都收。它们的 context_window / max_output_tokens 是暂定值（同族模型的数），不是上游给的。
const thirdParty = (slug, display_name) => ({
  slug,
  display_name,
  context_window: 1048576,
  max_output_tokens: 100000,
  input_modalities: ["text"],
  supported_in_api: true,
  visibility: "list",
  supported_reasoning_levels: [
    { effort: "none", description: "关闭思考" },
    { effort: "high", description: "高强度思考" },
    { effort: "max", description: "最大强度思考" },
  ],
})
const EXTRA_CATALOG = [
  {
    slug: "xdeepseek-flash-in",
    display_name: "DeepSeek-V4.1-Flash",
    context_window: 1048576,
    max_output_tokens: 100000,
    input_modalities: ["text"],
    supported_in_api: true,
    visibility: "list",
    supported_reasoning_levels: [
      { effort: "none", description: "关闭思考" },
      { effort: "high", description: "高强度思考" },
      { effort: "max", description: "最大强度思考" },
    ],
  },
  thirdParty("zhipu/glm-5.4", "GLM-5.4"),
  thirdParty("zhipu/glm-5.3", "GLM-5.3"),
  thirdParty("zhipu/glm-5.3-flash", "GLM-5.3-Flash"),
  thirdParty("moonshot/kimi-k2.8-preview", "Kimi-K2.8-Preview"),
]

// 星火系列模型：目录 id 以 spark- 打头（启动表 Spark-X2.6 / Spark-X2.6-Lite /
// Spark-X2.5，实时目录同名）。只有它们扣星火积分，其它模型（DeepSeek、GLM、
// Auto）扣通用积分（plugins#990）。
const SPARK_MODEL = /^spark-/i

// sparkModelIds 是星火积分窗口要圈住的模型：账号实时目录里的星火模型（有目录时
// 以目录为准，限免标记也以目录为准），再并上启动表里目录没列的星火模型。限免
// 模型不扣积分，不圈进去——星火积分用光不该挡住它。
function sparkModelIds(models) {
  const ids = new Set()
  const listed = new Set()
  for (const [key, m] of Object.entries(models && typeof models === "object" ? models : {})) {
    const id = typeof m?.id === "string" && m.id ? m.id : key
    if (!SPARK_MODEL.test(id)) continue
    listed.add(id)
    if (m?.free !== true) ids.add(id)
  }
  for (const m of BOOTSTRAP) {
    if (SPARK_MODEL.test(m.id) && !listed.has(m.id) && !m.free) ids.add(m.id)
  }
  return [...ids].sort()
}

function join(...parts) {
  return parts.join("/")
}

// rowFromCatalogEntry 把 model-manager 的一个模型变成 OpenCode 的 Model。
// 套餐不按 token 计费，无 cost；倍率上游未给出，不标。
function rowFromCatalogEntry(m) {
  const image = Array.isArray(m?.input_modalities) && m.input_modalities.includes("image")
  const efforts = Array.isArray(m?.supported_reasoning_levels)
    ? m.supported_reasoning_levels.filter((l) => typeof l?.effort === "string" && l.effort)
    : []
  const reasoning = efforts.some((l) => l.effort !== "none")
  const variants = reasoning
    ? Object.fromEntries(efforts.map((l) => [l.effort, { reasoningEffort: l.effort }]))
    : undefined
  const free = m?.badge?.text?.en === "Free"
  return {
    id: m.slug,
    name: m.display_name ?? m.slug,
    limit: {
      context: typeof m?.context_window === "number" && m.context_window > 0 ? m.context_window : 0,
      output: typeof m?.max_output_tokens === "number" && m.max_output_tokens > 0 ? m.max_output_tokens : 32768,
    },
    reasoning,
    tool_call: true,
    ...(variants ? { variants } : {}),
    ...(free ? { free: true } : {}),
    modalities: { input: image ? ["text", "image"] : ["text"], output: ["text"] },
    capabilities: {
      reasoning,
      toolcall: true,
      attachment: image,
      input: { text: true, image },
      output: { text: true },
    },
  }
}

function bootstrapRows() {
  return Object.fromEntries(
    BOOTSTRAP.map((m) => [
      m.id,
      {
        id: m.id,
        name: m.name,
        limit: { context: m.context, output: m.output },
        reasoning: true,
        tool_call: true,
        ...(m.free ? { free: true } : {}),
        modalities: { input: ["text"], output: ["text"] },
        capabilities: {
          reasoning: true,
          toolcall: true,
          attachment: false,
          input: { text: true, image: false },
          output: { text: true },
        },
      },
    ]),
  )
}

// registryDataRoots 读注册表里登记的各 profile 数据根目录（Windows）。
function registryDataRoots(registryQuery = defaultRegistryQuery) {
  const roots = []
  for (const prefix of REGISTRY_PREFIXES) {
    const value = registryQuery(REGISTRY_KEY, `${prefix}DataRoot`)
    if (value) roots.push(value)
  }
  return roots
}

function defaultRegistryQuery(key, valueName) {
  if (process.platform !== "win32") return null
  try {
    const r = spawnSync("reg", ["query", key, "/v", valueName, "/reg:64"], { timeout: 5000, windowsHide: true })
    const out = `${r.stdout ?? ""}`
    const m = out.match(/REG_SZ\s+(\S[^\r\n]*)/)
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}

// readAcodeConfigToken 兜底：从 acode 内核的 config.toml 取凭据。
function readAcodeConfigToken(content) {
  const section = content.match(/^\s*\[\s*model_providers\s*\.\s*astron-spark\s*\]\s*$/m)
  if (!section) return null
  const after = content.slice(section.index + section[0].length)
  const nextSection = after.search(/^\s*\[/m)
  const body = nextSection >= 0 ? after.slice(0, nextSection) : after
  const token = body.match(/^\s*experimental_bearer_token\s*=\s*"([^"]+)"\s*$/m)?.[1]
  const uid = body.match(/^\s*uid\s*=\s*"([^"]+)"\s*$/m)?.[1]
  return token ? { key: token, uid: uid ?? undefined } : null
}

// readDesktopCredential 找到桌面端登录态并返回 { key, uid, session, source }。
// session 是账号面的 Cookie 材料（token/ssoSessionId/accountId），积分与签到用。
// 找不到抛错，error message 面向用户。
function readDesktopCredential({ env = process.env, homedir = osHomedir(), readFileImpl, registryQuery } = {}) {
  const readFile = readFileImpl ?? ((path) => readFileSync(path, "utf8"))
  const sessionPaths = []
  const configPaths = []
  const configured = env.ASTUDIO_HOME?.trim() || env.SYNARA_HOME?.trim()
  if (configured) {
    sessionPaths.push(join(configured, "userdata", "astron-session.json"))
    configPaths.push(join(configured, "runtime", "acode-home", "config.toml"))
  }
  for (const root of registryDataRoots(registryQuery)) {
    sessionPaths.push(join(root, "userdata", "astron-session.json"))
    configPaths.push(join(root, "runtime", "acode-home", "config.toml"))
  }
  for (const p of SESSION_FALLBACKS) sessionPaths.push(p(homedir))
  for (const p of ACODE_CONFIG_FALLBACKS) configPaths.push(p(homedir))

  const problems = []
  for (const path of sessionPaths) {
    const raw = readFileOrNull(path, readFile, problems)
    if (raw === null) continue
    let session
    try {
      session = JSON.parse(raw)
    } catch {
      problems.push(`${path} 不是有效 JSON`)
      continue
    }
    if (session.banned === true) throw Object.assign(new Error(`AStudio 账号已被封禁（${path}）`), { code: "banned" })
    const key = typeof session.modelBearerToken === "string" && session.modelBearerToken.trim()
      ? session.modelBearerToken.trim()
      : typeof session.token === "string" && session.token.trim()
        ? session.token.trim()
        : null
    if (!key) {
      problems.push(`${path} 里没有 modelBearerToken/token`)
      continue
    }
    if (key.length > 4096) {
      problems.push(`${path} 的凭据异常地长`)
      continue
    }
    const uid = typeof session.uid === "string" && session.uid.trim() ? session.uid.trim() : undefined
    const cookieSession = typeof session.token === "string" && session.token.trim() && typeof session.accountId === "string" && session.accountId.trim()
      ? { token: session.token.trim(), ssoSessionId: typeof session.ssoSessionId === "string" ? session.ssoSessionId.trim() : undefined, accountId: session.accountId.trim() }
      : undefined
    return { key, uid, session: cookieSession, source: path }
  }

  for (const path of configPaths) {
    const raw = readFileOrNull(path, readFile, problems)
    if (raw === null) continue
    const parsed = readAcodeConfigToken(raw)
    if (parsed) return { ...parsed, session: undefined, source: path }
    problems.push(`${path} 里没有 astron-spark 凭据`)
  }

  const detail = problems.length ? `：${problems.join("；")}` : ""
  // 「什么都没找到」与「有数据但读不出来」分开说：后者的用户多半已经装好了。
  const message = problems.length
    ? `AStudio 桌面端登录态读不出来${detail}。请先启动 AStudio 并登录，或改用「粘贴 modelBearerToken」方式。`
    : "未找到 AStudio 桌面端登录态。请先启动 AStudio 并登录，或改用「粘贴 modelBearerToken」方式。"
  throw Object.assign(
    new Error(message),
    // problems 为空 = 这些路径上什么都没有（新机器）；非空 = 有 AStudio 的数据但用不了。
    { code: problems.length ? "unreadable" : "missing" },
  )
}

// readFileOrNull 读一个候选文件：不存在（ENOENT）算「这台机器上没有」，别的读盘
// 错误（权限、I/O）要留进 problems，否则用户只会看到「没装」而看不出是读不了。
function readFileOrNull(path, readFile, problems) {
  try {
    return readFile(path)
  } catch (error) {
    if (error?.code !== "ENOENT") problems.push(`${path} 读取失败（${error?.message ?? "未知错误"}）`)
    return null
  }
}

// 桌面端 buildAstronCookieHeader 的等价实现（agent.xfyun.cn 的 Cookie 会话）。
function buildCookieHeader(session) {
  const parts = []
  if (session?.ssoSessionId) parts.push(`ssoSessionId=${session.ssoSessionId}`, `sso_sessionid=${session.ssoSessionId}`)
  if (session?.accountId) parts.push(`account_id=${session.accountId}`)
  if (session?.token) parts.push(`token=${session.token}`)
  return parts.join("; ")
}

// maskSaid 把应答里像令牌的一串打码（会话值、JWT、Bearer 值），只留应答自己的
// 话：请求里的 Cookie、头、凭据一个都不该从失败消息里漏出去（plugins#2342）。
function maskSaid(said, session) {
  let out = String(said ?? "")
  for (const v of [session?.token, session?.ssoSessionId, session?.accountId]) {
    if (typeof v === "string" && v.length >= 8) out = out.split(v).join("…")
  }
  return out
    .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g, "…")
    .replace(/\b(bearer)\s+[^\s"',;]+/gi, "$1 …")
}

// fieldSaid 是 JSON 应答里 desc 之外的话（message、msg）：空白折叠、打码、约 200
// 字封顶。空串表示应答没有可说的一句话。
const SAID_MAX = 200
function fieldSaid(value, session) {
  if (typeof value !== "string") return ""
  const said = maskSaid(value.replace(/\s+/g, " ").trim(), session)
  if (!said) return ""
  return said.length > SAID_MAX ? said.slice(0, SAID_MAX).trimEnd() + "…" : said
}

// textSaid 是不是 JSON 的应答正文开头约 200 字：HTML 页面去掉标签、空白折叠、
// 打码。空 body 一律返回空串——那种情况的消息和以前一字不差。
function textSaid(raw, session) {
  const head = String(raw ?? "").trim().slice(0, 16384) // 一页的开头足够取出它前几句话
  if (!head) return ""
  const said = maskSaid((/^\s*</.test(head) ? head.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ") : head).replace(/\s+/g, " ").trim(), session)
  if (!said) return ""
  return said.length > SAID_MAX ? said.slice(0, SAID_MAX).trimEnd() + "…" : said
}

// studioJson 调账号面接口；信封 flag:true&&code:0 视为成功并返回 data，
// 401/403（含 code 80000 登录异常）抛带 signIn:"expired" 的错。
async function studioJson(path, { session, fetchImpl, method = "GET", body, operation = path }) {
  let res
  try {
    res = await fetchImpl(new URL(path, STUDIO_API_BASE), {
      method,
      headers: {
        accept: "application/json",
        clientType: CLIENT_TYPE,
        studioVersion: STUDIO_VERSION,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        cookie: buildCookieHeader(session),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    })
  } catch (error) {
    throw Object.assign(new Error(`${operation} 网络失败：${error?.cause?.code || error?.message || "未知错误"}`), { transient: true })
  }
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error(`AStudio 会话已失效（HTTP ${res.status}），请重新登录 AStudio`), { signIn: "expired" })
  }
  // body 只读一次：先取文本再自己解析——不是 JSON 的应答要留下正文开头的话
  // （plugins#2342），而 json() 读完就没了。
  let raw = null
  try {
    raw = typeof res.text === "function" ? await res.text() : null
  } catch {
    raw = null
  }
  let payload
  let parsed = false
  if (raw === null) {
    try {
      payload = await res.json()
      parsed = true
    } catch {}
  } else {
    try {
      payload = JSON.parse(raw)
      parsed = true
    } catch {}
  }
  if (!parsed) {
    const said = textSaid(raw, session)
    throw new Error(`${operation} 返回的不是 JSON（HTTP ${res.status}${said ? `：${said}` : ""}）`)
  }
  const envelope = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}
  if (!res.ok || (envelope.flag === false || (envelope.code !== undefined && envelope.code !== 0))) {
    if (envelope.code === 80000 || /重新登录/.test(String(envelope.desc ?? ""))) {
      throw Object.assign(new Error(`AStudio 会话已失效，请重新登录 AStudio`), { signIn: "expired" })
    }
    // desc 优先、照旧原样；它没有时才补 message / msg（以前这两个字段被丢掉，
    // 失败的签到在卡片和 magpie 日志里只剩一个状态码）。登录失效的判定仍只看
    // code 80000 与 desc，一个字都没改。
    const said = envelope.desc ? String(envelope.desc) : fieldSaid(envelope.message ?? envelope.msg, session)
    throw Object.assign(new Error(`${operation} 失败（HTTP ${res.status}${said ? `：${said}` : ""}）`), {
      transient: res.status >= 500,
    })
  }
  return envelope.data
}

// 网页登录换发模型凭据：桌面端启动时的同款 POST（Cookie 鉴权），返回
// modelBearerToken（JWT，实测 3 年有效期；换发后旧 token 仍可用）。
// 请求装配与错误分类都走 studioJson，别再抄一份（抄本必然与正本漂移）。
async function exchangeModelToken(session, fetchImpl) {
  const data = await studioJson("auth/bearer-token", {
    session,
    fetchImpl,
    method: "POST",
    operation: "换发模型凭据",
  })
  const token = data?.modelBearerToken
  if (typeof token !== "string" || !token) throw new Error("换发模型凭据失败：返回里没有 modelBearerToken")
  return token
}

// 新计费迁移：桌面端 migrateModelCredential 的等价实现。没迁过的账号，积分页
// 显示有余额，模型网关却答 429 astron_points_exhausted（#990、煮酒 12-10）。
// 尽力而为：5 秒内最多 5 次，只重试 408/425/429/5xx 与网络错，其余直接收手；
// 从不抛错，迁移失败不挡登录也不挡请求。Idempotency-Key 每轮一个，重试共用。
async function migrateModelCredential(key, uid, { fetchImpl, nowMs = () => Date.now(), timeoutMs = MIGRATION_TIMEOUT_MS } = {}) {
  if (!key || !uid) return false
  const deadline = nowMs() + timeoutMs
  const init = {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
      "Idempotency-Key": globalThis.crypto.randomUUID(),
    },
    body: JSON.stringify({ user_id: String(uid) }),
    redirect: "error",
  }
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const remaining = deadline - nowMs()
    if (remaining <= 0) return false
    try {
      const res = await fetchImpl(BILLING_MIGRATION_URL, { ...init, signal: AbortSignal.timeout(remaining) })
      await res.text?.().catch(() => {})
      if (res.ok) return true
      if (res.status !== 408 && res.status !== 425 && res.status !== 429 && res.status < 500) return false
    } catch {}
  }
  return false
}

// 模型凭据是 HS256 JWT，载荷带 uid（迁移要的就是它）；不是 JWT 时返回空串。
function uidFromModelToken(key) {
  try {
    const part = String(key).split(".")[1]
    if (!part) return ""
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    const uid = claims?.uid ?? claims?.user_id ?? claims?.sub
    return uid === undefined || uid === null ? "" : String(uid)
  } catch {
    return ""
  }
}

// 桌面端 3.7.3 发给模型网关的每个内置模型请求（model-gateway coordinator 的
// credentials().connection）带 clientType、studioVersion 两个头，请求体里再放
// user: <uid>（projectedBody 的 builtinUid，盖过请求自带的）。插件以前只带
// Bearer，三样都没有（plugins#2535）。
function modelHeaders() {
  return { clientType: CLIENT_TYPE, studioVersion: STUDIO_VERSION }
}

// 网关对账号没有该模型有效订单/额度的回答：HTTP 200 的流里一个 error（或
// response.failed）事件，"no valid authorization: the account lacks an active
// order, has insufficient quota, or the order is invalid"（plugins#2535 的原文）。
// 桌面端 classifyUpstreamError 把 code 或 message 里有这几个字的错误判成
// insufficient_quota，upstreamErrorStatus 回 429，界面说「当前模型配额已用尽，
// 请切换其他模型继续使用」。
const NO_ORDER = /no valid authorization/i
// 但报告人的账号所有模型都这样报，换成桌面端登录态重新添加同一个账号就通了
// （#2535），所以这句话也可能是凭据的问题：提示里把这条路一并说出来。
const NO_ORDER_HINT =
  "AStudio：这个账号没有该模型的有效订单或额度（桌面端同样报「当前模型配额已用尽，请切换其他模型继续使用」），可在 AStudio 积分页查看订单与积分。如果限免的 Spark-X2.6-Lite 也这样报，多半是这份凭据的问题：用「读取 AStudio 桌面端登录态」重新添加这个账号"
// 流开头最多看这么多字节找那个 error 事件；看到第一个正文事件就原样放行。
const PEEK_BYTES = 64 * 1024

// noOrderOf 读出一个错误对象里的「无有效订单」拒绝：{ message, code } 或 null。
function noOrderOf(value) {
  const v = value && typeof value === "object" ? value : {}
  const e = typeof v.error === "string" ? { message: v.error } : v.error && typeof v.error === "object" ? v.error : v.response?.error && typeof v.response.error === "object" ? v.response.error : v
  const message = typeof e.message === "string" ? e.message : ""
  const code = typeof e.code === "string" || typeof e.code === "number" ? String(e.code) : ""
  return NO_ORDER.test(message) || NO_ORDER.test(code) ? { message: message || code, code } : null
}

function noOrderReply(said, res) {
  const headers = new Headers({ "content-type": "application/json" })
  const id = res.headers?.get?.("x-request-id")
  if (id) headers.set("x-request-id", id)
  const message = `${said.message.trim()} — ${NO_ORDER_HINT}`
  return new Response(JSON.stringify({ error: { message, type: "insufficient_quota", code: "insufficient_quota", upstream_code: said.code || null } }), {
    status: 429,
    statusText: "Too Many Requests",
    headers,
  })
}

// streamVerdict 看已到的完整 SSE 事件：「无有效订单」的 error 给出它，第一个正文
// 事件（created/in_progress 之外的）给 "pass"，还看不出来给 null。
function streamVerdict(text) {
  const events = text.split(/\r?\n\r?\n/)
  events.pop() // 最后一段可能还没收全
  for (const event of events) {
    let name = ""
    const data = []
    for (const line of event.split(/\r?\n/)) {
      if (line.startsWith("event:")) name = line.slice(6).trim()
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
    }
    if (!data.length) continue
    let obj
    try {
      obj = JSON.parse(data.join("\n"))
    } catch {
      return "pass"
    }
    const type = typeof obj?.type === "string" ? obj.type : name
    if (type === "response.created" || type === "response.in_progress") continue
    if (type === "error" || type === "response.failed") return noOrderOf(obj) ?? invalidPromptOf(obj) ?? "pass"
    return "pass"
  }
  return null
}

// 各模型的上下文窗口（补位表或实时目录的 limit.context），models 钩子拉到目录时
// 刷新；modelFetch 判断网关的 invalid_prompt 是不是超窗时用。
const windowsById = new Map(BOOTSTRAP.filter((m) => m.context > 0).map((m) => [m.id, m.context]))
for (const m of EXTRA_CATALOG) if (m.context_window > 0) windowsById.set(m.slug, m.context_window)

// 历史里较早步骤的 reasoning 项不回放（plugins#3076，yetone/magpie#11796）。
// AStudio 的网关把它们计入上下文窗口：2027-01-01 实测，同一份 4.27 MB 的请求
// 不带它们是 49 万 token，带着是 118 万，超过 1,048,576 的窗口，网关只回
// invalid_prompt；整段去掉照常回答。最后一步的留着：那一步的工具调用正等着结果。
function withoutOldReasoning(input) {
  if (!Array.isArray(input)) return input
  // 从末尾越过最后一步的工具结果、工具调用，它们前面紧挨着的 reasoning 项是
  // 最后一步的，留着；更早的都去掉。
  let i = input.length - 1
  while (i >= 0 && input[i]?.type === "function_call_output") i--
  while (i >= 0 && (input[i]?.type === "function_call" || input[i]?.type === "reasoning")) i--
  const keepFrom = i + 1
  const kept = input.filter((item, k) => item?.type !== "reasoning" || k >= keepFrom)
  return kept.length === input.length ? input : kept
}

// 网关对超窗的请求只说 invalid request（code invalid_prompt），没有一个长度
// 字样，magpie 认不出是超窗，当成普通 400 停掉整组。请求按 magpie 的口径
// （字节 ÷ 4）估到窗口的八成以上时，把它说成 too long：实测网关数出的 token
// 比这个估算高（那次 12–18%）。只认这句光秃秃的拒绝（8 次失败都是它）：带了
// 具体毛病的（参数、取值……）是别的拒绝，和更小的请求一样原文交回。
function unsaidTooLong(said, body, model) {
  const words = String(said?.message ?? "").trim().replace(/[.!]+$/, "").toLowerCase()
  const limit = windowsById.get(model) ?? 0
  if (said?.code !== "invalid_prompt" || (words !== "" && words !== "invalid request") || !(limit > 0)) return null
  const tokens = Math.round(Buffer.byteLength(String(body ?? ""), "utf8") / 4)
  if (tokens < limit * 0.8) return null
  // 估算还在窗口内就不说"超过窗口"，和 magpie 自己 tooLongUnsaid 的两种说法一致。
  const over = tokens < limit ? `more than ${model} takes here, though its context window is ${limit}` : `more than ${model}'s context window of ${limit}`
  return `AStudio: prompt is too long: about ${tokens} tokens, ${over} (the gateway answered invalid_prompt for it)`
}

// invalidPromptOf 读出一个错误体（或 error、response.failed 事件）里的
// invalid_prompt：{ code, message }，不是它的给 null。
function invalidPromptOf(value) {
  const v = value && typeof value === "object" ? value : {}
  const e = v.error && typeof v.error === "object" ? v.error : v.response?.error && typeof v.response.error === "object" ? v.response.error : v
  return e.code === "invalid_prompt" ? { code: "invalid_prompt", message: String(e.message ?? "") } : null
}

function tooLongReply(message, res) {
  const headers = new Headers({ "content-type": "application/json" })
  // 网关说了要不要重试的照带：magpie 按候选认 X-Should-Retry（yetone/magpie#10269）。
  for (const name of ["x-request-id", "x-should-retry"]) {
    const value = res.headers?.get?.(name)
    if (value) headers.set(name, value)
  }
  return new Response(JSON.stringify({ error: { message, type: "invalid_request_error", code: "context_length_exceeded", upstream_code: "invalid_prompt" } }), {
    status: 400,
    statusText: "Bad Request",
    headers,
  })
}

// modelFetch 发模型请求：/responses 的 JSON 体带上 uid，较早步骤的 reasoning 项
// 不回放（withoutOldReasoning）；回答里的「无有效订单」拒绝（错误体，或流里正文
// 之前的 error 事件）换成桌面端的 429 insufficient_quota；估到窗口八成以上的请求
// 吃到的 invalid_prompt 说成 too long（unsaidTooLong）；其余原样交回。网关的
// 拒绝是 HTTP 200 里带着的，所以看 code，不看状态。
function modelFetch(uid, fetchImpl) {
  return async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url ?? String(input)
    let next = init
    let model = ""
    if (typeof init.body === "string" && /\/responses(?:\?|$)/.test(url)) {
      try {
        const body = JSON.parse(init.body)
        if (body && typeof body === "object" && !Array.isArray(body)) {
          model = typeof body.model === "string" ? body.model : ""
          const trimmed = withoutOldReasoning(body.input)
          if (trimmed !== body.input || uid) next = { ...init, body: JSON.stringify({ ...body, ...(uid ? { user: uid } : {}), input: trimmed }) }
        }
      } catch {}
    }
    const res = await fetchImpl(input, next)
    if (!res?.body || typeof res.headers?.get !== "function") return res
    const type = res.headers.get("content-type") ?? ""
    if (/text\/event-stream/i.test(type) && res.ok) return await peekStream(res, next.body, model)
    if (res.ok && !/json/i.test(type)) return res
    if (Number(res.headers.get("content-length")) > PEEK_BYTES) return res
    const text = await res.text()
    let payload = null
    try {
      payload = JSON.parse(text)
    } catch {}
    const unsaid = payload ? unsaidTooLong(invalidPromptOf(payload), next.body, model) : null
    if (unsaid) return tooLongReply(unsaid, res)
    let said = payload ? noOrderOf(payload) : NO_ORDER.test(text) ? { message: text.trim().slice(0, 500), code: "" } : null
    if (said) return noOrderReply(said, res)
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
  }
}

// peekStream 读流的开头，直到能判定：拒绝就换成 429，否则把已读的连同剩下的
// 原样接上交回（同样的状态与头）。
async function peekStream(res, reqBody, model) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const held = []
  let text = ""
  let verdict = null
  let done = false
  while (!verdict) {
    const step = await reader.read()
    if (step.done) {
      done = true
      break
    }
    held.push(step.value)
    text += decoder.decode(step.value, { stream: true })
    verdict = streamVerdict(text) ?? (text.length > PEEK_BYTES ? "pass" : null)
  }
  if (!verdict && done) verdict = streamVerdict(text + "\n\n") ?? "pass"
  // 网关的 invalid_prompt：估到窗口八成以上的请求说成 too long；更小的请求
  // 原样放行，交给 magpie。
  const order = verdict !== "pass" && typeof verdict?.message === "string" && NO_ORDER.test(verdict.message)
  const unsaid = !order && verdict?.code === "invalid_prompt" ? unsaidTooLong(verdict, reqBody, model) : null
  if (order || unsaid) {
    if (!done) await reader.cancel().catch(() => {})
    return order ? noOrderReply(verdict, res) : tooLongReply(unsaid, res)
  }
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of held) controller.enqueue(chunk)
      if (done) controller.close()
    },
    async pull(controller) {
      if (done) return
      try {
        const step = await reader.read()
        if (step.done) {
          done = true
          controller.close()
        } else controller.enqueue(step.value)
      } catch (error) {
        controller.error(error)
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
}

// 登录回调里的两次网络读：只有网络/5xx 这类瞬时失败重试，会话失效与确定性
// 4xx 不重试——用户刚在浏览器里登完，一次抖动不该把整次登录作废。
async function retryTransient(fn, sleep, attempts = 3, delayMs = 2000) {
  for (let i = 0; ; i++) {
    try {
      return await fn()
    } catch (error) {
      if (!error?.transient || i + 1 >= attempts) throw error
      await sleep(delayMs)
    }
  }
}

async function fetchCatalog(key, fetchImpl) {
  return await fetchImpl(MODEL_MANAGER_URL, {
    headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  })
}

// authResult 把读到的桌面端凭据变成 magpie 的登录结果：带 key 会被存成 API key，
// metadata 整份留给 loader / usage / checkin（session 是账号面的 Cookie 材料）。
function authResult(cred) {
  return {
    type: "success",
    key: cred.key,
    // 实测 uid === account_id；session 里缺 uid 的旧登录态退回 account_id，
    // 否则 accountId 为空会让宿主把多个账号塌进同一格。
    accountId: cred.uid || cred.session?.accountId,
    metadata: {
      uid: cred.uid,
      source: cred.source,
      method: "desktop",
      session: cred.session,
    },
  }
}

// probeDesktopCredential 读一次桌面端登录态，把「没找到」变成返回值而不是异常。
function probeDesktopCredential(deps = {}) {
  try {
    return { cred: readDesktopCredential(deps) }
  } catch (error) {
    return { error }
  }
}

// waitForDesktopCredential 轮询磁盘，等用户在本机装好并登录桌面端。返回
// {status:"ready", result} / {status:"timeout", error} / {status:"aborted"}。
async function waitForDesktopCredential({ read, sleep, now, signal, waitMs = DESKTOP_WAIT_MS, stepMs = DESKTOP_POLL_MS }) {
  const deadline = now() + waitMs
  for (;;) {
    // magpie 取消登录时会 abort 这个 signal，别再空转剩下的几分钟。
    if (signal?.aborted) return { status: "aborted" }
    const trial = read()
    if (trial.cred) return { status: "ready", result: authResult(trial.cred) }
    if (now() >= deadline) return { status: "timeout", error: trial.error }
    await sleep(stepMs)
  }
}

// reasonOf 把读盘失败压成一句给用户看的话（超时失败时带上最后一次的原因）。
function reasonOf(error) {
  return error?.code === "unreadable" || error?.code === "banned"
    ? error.message
    : "本机没有 AStudio 桌面端登录态"
}

function createPlugin({ client, fetchImpl = globalThis.fetch, env = process.env, homedir = osHomedir(), registryQuery, readFileImpl, sleepImpl, nowMsImpl = () => Date.now(), browserModule = browserDefault } = {}) {
  const cdpURL = env.ASTUDIO_BROWSER_CDP?.trim()
  const sleep = sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))

  // 每个模型凭据每进程迁一次；并发的第一批请求共用同一个结果。
  const migrations = new Map()
  function migrateOnce(key, uid) {
    if (!uid) return Promise.resolve(false)
    const id = `${uid}\n${key}`
    if (!migrations.has(id)) migrations.set(id, migrateModelCredential(key, uid, { fetchImpl, nowMs: nowMsImpl }))
    return migrations.get(id)
  }

  const recoveries = new Map()
  const mismatchedSession = "AStudio 网页会话与账号不匹配，请重新登录"
  async function sessionFor(auth, getAuth) {
    const { method, browserContextId, session, uid } = auth.metadata ?? {}
    if (!browserContextId || method !== "web") return session ?? undefined
    const identities = [auth.accountId, uidFromModelToken(auth.key), uid].filter(Boolean)
    if (identities.length && String(identities[0]) !== session?.accountId) return null
    if (!cdpURL || !session?.ssoSessionId || !session.accountId || !client?.auth?.set) return session
    if (!identities.length || identities.some(id => String(id) !== session.accountId)) return session
    const key = JSON.stringify([session.accountId, browserContextId])
    if (recoveries.has(key)) return recoveries.get(key)
    const pending = browserModule.recoverSession({
      cdpURL, browserContextId, session, url: STUDIO_WEB_URL,
      async save(fresh, id) {
        const membership = await studioJson("membership/me", { session: fresh, fetchImpl, operation: "会员信息" })
        if (String(membership?.uid ?? "").trim() !== String(identities[0])) throw new Error("AStudio 账号不匹配")
        // OpenCode binds auth.set to the active account, which can change during navigation.
        const current = await getAuth()
        if (current?.key !== auth.key || current.accountId !== auth.accountId || current.metadata?.browserContextId !== browserContextId) throw new Error("AStudio 登录态已变更")
        const body = { ...current, metadata: { ...current.metadata, browserContextId: id, session: fresh } }
        const result = await client.auth.set({ path: { id: ID }, body })
        if (result?.error) throw result.error
      },
    }).catch(() => session).finally(() => recoveries.delete(key))
    recoveries.set(key, pending)
    return pending
  }

  async function readBalance(session) {
    return await studioJson("points/balance", { session, fetchImpl, operation: "积分余额" })
  }

  // points/details 的时间参数格式（网页端同款）：`YYYY-MM-DD HH:mm:ss`，服务端
  // 按北京时间解释。窗口必须用 +08:00 的墙上时间算：本地时区（TZ=America/
  // Los_Angeles）或 UTC 机器会把当天的 GRANT 行算到窗口外，签到误报 inactive。
  // 时间只从 nowMsImpl 取，测试才能把时钟钉住。
  const CST_OFFSET_MS = 8 * 3600 * 1000
  function cstStamp(ms) {
    const d = new Date(ms + CST_OFFSET_MS)
    const p2 = (n) => String(n).padStart(2, "0")
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`
  }
  const cstDayStart = (ms) => Math.floor((ms + CST_OFFSET_MS) / 86400000) * 86400000 - CST_OFFSET_MS
  const cstDayOf = (ms) => Math.floor((ms + CST_OFFSET_MS) / 86400000)

  // 当日「每日登录赠送」入账流水。网页后台的获得明细（points/details
  // direction=CREDIT）是权威数据源：发放一旦发生就有 GRANT 行，不管由哪个
  // 端触发（桌面端 complete 弹窗、服务端批量），都是唯一可信的到账证据。
  async function readDailyGrantLedger(session) {
    const now = nowMsImpl()
    const query = `pageNum=1&pageSize=50&direction=CREDIT&startTime=${encodeURIComponent(cstStamp(cstDayStart(now)))}&endTime=${encodeURIComponent(cstStamp(now))}`
    const data = await studioJson(`points/details?${query}`, { session, fetchImpl, operation: "获得明细" })
    const items = Array.isArray(data?.items) ? data.items : []
    return items.find((item) => item?.direction === "CREDIT" && item?.operation === "GRANT" && item?.reason === "每日登录赠送") ?? null
  }

  // 星火积分最近到期批次里还没花掉的量（raccoon 同款算法）：流水只给发放额
  // （面值），余额才是还没花掉的量。到期提示要说的是「这批还剩多少」，不是它
  // 当初发了多少（plugins#2076：面值把花光的批次说成还在到期，额度优先的路由
  // 就一直排它第一）。
  // 服务端时间戳是北京时间的裸串（无时区标记），显式钉 +08:00：
  // 不同运行时对无时区 ISO 串的解释不同（node=本地时区、bun=UTC）。
  const parseCST = (s) => Date.parse(/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}+08:00`)
  async function readSparkExpiry(session, balance) {
    const now = nowMsImpl()
    const startTime = encodeURIComponent(cstStamp(now - 60 * 86400000))
    const endTime = encodeURIComponent(cstStamp(now))
    // 60 天窗口里每天一笔 GRANT，一页 50 行装不下——逐页读，最多 10 页，
    // 用整行去重防服务端忽略 pageNum 时重复累加。
    const seen = new Set()
    const rows = []
    for (let page = 1; page <= 10; page++) {
      const data = await studioJson(
        `points/details?pageNum=${page}&pageSize=50&direction=CREDIT&startTime=${startTime}&endTime=${endTime}`,
        { session, fetchImpl, operation: "获得明细" },
      )
      const batch = Array.isArray(data?.items) ? data.items : []
      for (const item of batch) {
        const key = JSON.stringify(item)
        if (seen.has(key)) continue
        seen.add(key)
        rows.push(item)
      }
      if (batch.length < 50) break
    }
    // 未过期的星火积分批次（流水给的是发放额）。
    const grants = []
    for (const item of rows) {
      if (item?.assetCode !== "SPARK_POINTS") continue
      const amount = Number(item?.amount)
      const expMs = item?.expireTime ? parseCST(item.expireTime) : NaN
      if (!Number.isFinite(amount) || amount <= 0) continue
      if (!Number.isFinite(expMs) || expMs <= now) continue
      grants.push({ pts: amount, expMs })
    }
    if (!grants.length) return null
    // 余额读不到就不知道还剩多少：不说到期，也不让路由按它排。
    let left = Number(balance)
    if (!Number.isFinite(left) || left <= 0) return null
    // 余额摊到各批次上：服务端按先到期先扣，余额就留在后到期的批次里，从后到期
    // 的那批起摊（每批最多摊到它的面值；摊不下的余额不算到任何批次头上）。
    const held = [...grants]
      .sort((a, b) => b.expMs - a.expMs)
      .map((g) => {
        const h = Math.min(g.pts, left)
        left -= h
        return { expMs: g.expMs, held: h }
      })
    // 最早到期、还留着积分的那批：花光的那批跳过——它不再损失什么，到期提示
    // 也不能指着它（额度优先的路由按最早到期排，指着空批次会让账号一直排第一）。
    let soonestMs = 0
    let expiring = 0
    for (const g of held) {
      if (g.held <= 0) continue
      if (!soonestMs || g.expMs < soonestMs) {
        soonestMs = g.expMs
        expiring = g.held
      } else if (g.expMs === soonestMs) {
        expiring += g.held
      }
    }
    if (!soonestMs) return null
    return { runsOutAt: new Date(soonestMs).toISOString(), runsOut: expiring }
  }

  async function readPopups(session) {
    return await studioJson("client-popups/pending", { session, fetchImpl, operation: "每日奖励弹窗" })
  }

  // 只认桌面端 complete 契约能接受的每日奖励弹窗：componentType 精确匹配，
  // popupId 为正整数，instanceKey 为非空字符串。其它弹窗（下载奖励、新人礼包、
  // 引导）一律不碰。
  function pickDailyRewardPopup(popups) {
    if (!Array.isArray(popups)) return null
    return (
      popups.find(
        (item) =>
          item?.componentType === "DAILY_REWARD_DIALOG" &&
          Number.isSafeInteger(item.popupId) &&
          item.popupId > 0 &&
          typeof item.instanceKey === "string" &&
          item.instanceKey.trim().length > 0,
      ) ?? null
    )
  }

  // 桌面端「知道了」按钮对应的写请求：完成这一条每日奖励弹窗。
  async function completeDailyRewardPopup(session, popup) {
    return await studioJson("client-popups/complete", {
      session,
      fetchImpl,
      method: "POST",
      operation: "每日奖励领取",
      body: { popupId: popup.popupId, instanceKey: popup.instanceKey },
    })
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // ??= 保留用户在 plugins.json 里自己配置的同名供应商。
      cfg.provider[ID] ??= {
        name: "AStudio",
        npm: "@ai-sdk/openai", // OpenAI Responses；网关在 baseURL 后拼 /responses
        api: MODEL_GATEWAY_BASE,
        models: bootstrapRows(),
      }
    },

    auth: {
      provider: ID,
      methods: [
        {
          type: "oauth",
          label: cdpURL ? "浏览器登录（外部 Chromium，可多账号）" : "浏览器登录（推荐，可多账号）",
          async authorize(_inputs, { signal } = {}) {
            const executable = cdpURL ? undefined : await browserModule.browserExecutable?.({ env })
            const harvesting = browserModule.startBrowserHarvest({ executable, cdpURL, deadlineMs: WEB_SIGNIN_WAIT_MS, startUrl: STUDIO_WEB_URL })
            harvesting.promise.catch(() => {})
            let cancellation
            const onAbort = () => cancellation ??= harvesting.abort().catch(() => {})
            const ensureActive = () => { if (cancellation) throw new Error("登录已取消") }
            const cleanup = setTimeout(onAbort, WEB_SIGNIN_WAIT_MS)
            // 别让这个兜底定时器拖住宿主的事件循环（测试里变成 5 分钟不退出）。
            cleanup.unref?.()
            if (signal?.aborted) onAbort()
            else if (typeof signal?.addEventListener === "function") signal.addEventListener("abort", onAbort, { once: true })
            return {
              url: "",
              opened: true, // 浏览器已由本插件弹出，宿主不要再开 url
              instructions: cdpURL ? "请在外部 Chromium 的独立标签页中登录讯飞账号，登录成功后标签页自动关闭。" : "已弹出专用浏览器窗口：请在里面登录讯飞账号（手机验证码或扫码均可），登录成功后本流程自动继续。",
              method: "auto",
              async callback(_code, { signal: callbackSignal } = {}) {
                if (callbackSignal?.aborted) onAbort()
                else if (typeof callbackSignal?.addEventListener === "function") callbackSignal.addEventListener("abort", onAbort, { once: true })
                let harvested, keepContext = false
                try {
                  harvested = await harvesting.promise
                  const membership = await retryTransient(
                    () => {
                      ensureActive()
                      return studioJson("membership/me", { session: harvested.session, fetchImpl, operation: "会员信息" })
                    },
                    sleep,
                  )
                  const uid = String(membership?.uid ?? "").trim()
                  if (!uid) throw new Error("AStudio 账号信息里没有 uid，无法确定账号")
                  if (cdpURL && uid !== harvested.session.accountId) throw new Error("AStudio 账号与登录会话不匹配")
                  const key = await retryTransient(() => {
                    ensureActive()
                    return exchangeModelToken(harvested.session, fetchImpl)
                  }, sleep)
                  if (cdpURL && !(await harvested.pages()).length) throw new Error("登录标签页已关闭")
                  ensureActive()
                  keepContext = !!cdpURL
                  return {
                    type: "success",
                    key,
                    accountId: uid,
                    metadata: {
                      uid,
                      method: "web",
                      source: STUDIO_WEB_URL,
                      ...(cdpURL ? { browserContextId: harvested.browserContextId } : {}),
                      session: harvested.session,
                    },
                  }
                } catch (error) {
                  return { type: "failed", error: error?.message ?? String(error) }
                } finally {
                  clearTimeout(cleanup)
                  signal?.removeEventListener?.("abort", onAbort)
                  callbackSignal?.removeEventListener?.("abort", onAbort)
                  if (cancellation) await cancellation
                  else if (harvested) {
                    await harvested.close({ keepContext }).catch(() => {})
                    if (!cdpURL) await browserModule.removeProfile(harvested.profilePath)
                  }
                }
              },
            }
          },
        },
        {
          // oauth 方式：magpie 不显示 key 输入框，authorize 必须立刻返回
          // { url, instructions, method, callback }，结果由 callback 交回。
          // 读得到就立刻完成（url 留空）；读不到就给出官网链接，边等边让用户去装。
          type: "oauth",
          label: "读取 AStudio 桌面端登录态",
          async authorize(_inputs, { signal } = {}) {
            const read = () => probeDesktopCredential({ env, homedir, registryQuery, readFileImpl })
            const probe = read()
            if (probe.cred) {
              return {
                url: "",
                instructions: `已读取本机 AStudio 登录态（${probe.cred.uid}），正在完成登录…`,
                method: "auto",
                callback: async () => authResult(probe.cred),
              }
            }
            // 硬失败：抛错让宿主把原因原样当登录失败显示（0.1.2810 也认 {type:"failed"}，
            // 但抛错在任何宿主版本上都成立），不能落到下面那条「装上吧」的说明里。
            if (probe.error?.code === "banned") throw new Error(probe.error.message)
            return {
              url: OFFICIAL_SITE,
              instructions:
                probe.error?.code === "unreadable"
                  ? `${probe.error.message}（上方链接是官网；在 AStudio 里登录或修好后，这一步会自动完成。）`
                  : "本机没有找到 AStudio 桌面端登录态。装上并登录 AStudio 桌面端就好——上方链接是官网，可下载；登录后这一步会自动完成。已有 token 的话，也可以改用「粘贴 modelBearerToken」。",
              method: "auto",
              callback: async (_code, { signal: callbackSignal } = {}) => {
                const waited = await waitForDesktopCredential({ read, sleep, now: nowMsImpl, signal: callbackSignal ?? signal })
                if (waited.status === "ready") return waited.result
                if (waited.status === "aborted") return { type: "failed", error: "登录已取消" }
                return {
                  type: "failed",
                  error: `仍未检测到 AStudio 桌面端登录态（最后一次：${reasonOf(waited.error)}）。装上或登录 AStudio 后，重新点一次「读取 AStudio 桌面端登录态」即可。`,
                }
              },
            }
          },
        },
        {
          type: "api",
          label: "粘贴 modelBearerToken",
          prompts: [
            {
              type: "password",
              key: "modelBearerToken",
              message: "modelBearerToken（astron-session.json 或 acode config.toml 里的值）",
              validate: (v) => (v && v.trim() ? undefined : "必填"),
            },
            {
              type: "text",
              key: "uid",
              message: "账号 uid（可选，用于显示，如 18800000000）",
            },
            {
              type: "password",
              key: "sessionToken",
              message: "网页会话 token（astron-session.json 的 token 字段；用于积分余额与每日签到）",
            },
            {
              type: "text",
              key: "accountId",
              message: "账号面 accountId（与 sessionToken 一起填，积分余额与签到才可用）",
            },
            {
              type: "password",
              key: "ssoSessionId",
              message: "ssoSessionId（可选，Cookie 会话补充材料）",
            },
          ],
          // 粘贴路径此前只问不存（没有 authorize，输入全部丢弃）。现在按桌面端
          // 成功返回的同一形状落库；token+accountId 齐才组得出 Cookie 会话。
          async authorize(inputs) {
            const key = String(inputs?.modelBearerToken ?? "").trim()
            if (!key) return { type: "failed", error: "modelBearerToken 必填" }
            if (key.length > 4096) return { type: "failed", error: "凭据异常地长" }
            const token = String(inputs?.sessionToken ?? "").trim()
            const accountId = String(inputs?.accountId ?? "").trim()
            const ssoSessionId = String(inputs?.ssoSessionId ?? "").trim()
            const uid = String(inputs?.uid ?? "").trim() || undefined
            const session = token && accountId
              ? { token, accountId, ...(ssoSessionId ? { ssoSessionId } : {}) }
              : undefined
            return {
              type: "success",
              key,
              accountId: accountId || uid,
              metadata: {
                uid,
                source: "paste",
                method: "paste",
                ...(session ? { session } : {}),
              },
            }
          },
        },
      ],
      // @ai-sdk/openai 把 apiKey 发成 Authorization: Bearer <key>。第一次用某个
      // 凭据前先跑一遍新计费迁移（每个凭据每进程一次），与桌面端换发凭据后的
      // 那一步相同；之前登录的账号也因此在升级后迁上。
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        // uid 以凭据自带的为准（粘贴登录的 uid 是手填的，可能填成了手机号）。
        const uid = uidFromModelToken(auth.key) || String(auth.metadata?.uid ?? "").trim()
        await migrateOnce(auth.key, uid)
        // 请求按桌面端的样子发（modelHeaders、modelFetch），配额拒绝按桌面端的分类回（plugins#2535）。
        return { baseURL: MODEL_GATEWAY_BASE, apiKey: auth.key, headers: modelHeaders(), fetch: modelFetch(uid, fetchImpl) }
      },
      // 有 Cookie 会话时显示真实积分余额与会员档；只有模型凭据时退回目录
      // 连通性检查。读取均不计费。
      async usage(getAuth, provider) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        const session = await sessionFor(auth, getAuth)
        if (session === null) return { error: mismatchedSession, signIn: "expired", windows: [] }
        // magpie 把 usage 的 user 当账号的显示名（盖过存下的名字）。粘贴登录问的
        // 「账号 uid（可选，用于显示…）」就是用户要看到的名字：填了就用它，不再被
        // membership.uid 盖掉（plugins#2745）。桌面端/浏览器登录的 uid 读自账号，
        // 仍以 membership.uid 为准。
        const shown = auth.metadata?.method === "paste" ? String(auth.metadata?.uid ?? "").trim() : ""
        const named = shown ? { user: shown } : {}
        // 账号面鉴权只需 ssoSessionId + account_id（2026-11-06 实测，token 可缺）；
        // account_id 是三种登录方式都有的最小标识。
        if (!session?.accountId) {
          let res
          try {
            res = await fetchCatalog(auth.key, fetchImpl)
          } catch (error) {
            return { error: `AStudio 不可达：${error?.cause?.code || error?.message || "网络错误"}`, windows: [] }
          }
          if (res.status === 401 || res.status === 403) {
            return { error: `AStudio 拒绝了这份凭据（HTTP ${res.status}），请重新登录`, signIn: "expired", windows: [] }
          }
          if (!res.ok) return { error: `AStudio 返回 HTTP ${res.status}`, windows: [] }
          return { plan: "AStudio", ...named, windows: [] }
        }
        // 单项失败不塌方（一边挂了另一边还能显示），但登录态过期必须透传，
        // 不能折叠成「账号信息读取失败」。
        const tolerate = (promise) =>
          promise.catch((error) => {
            if (error?.signIn === "expired") throw error
            return null
          })
        let balance, membership
        try {
          ;[balance, membership] = await Promise.all([
            tolerate(readBalance(session)),
            tolerate(studioJson("membership/me", { session, fetchImpl, operation: "会员信息" })),
          ])
        } catch (error) {
          return { error: error?.message ?? "AStudio 账号信息读取失败", signIn: "expired", windows: [] }
        }
        if (!balance && !membership) {
          return { error: "AStudio 账号信息读取失败", windows: [] }
        }
        const windows = []
        if (balance && typeof balance.totalBalance === "number") {
          windows.push({
            name: "通用积分",
            balance: balance.totalBalance,
            aside: false,
            ...(balance.activityNextExpireTime && balance.activityBalance > 0
              ? { runsOutAt: balance.activityNextExpireTime, runsOut: balance.activityBalance }
              : {}),
          })
        }
        if (balance && typeof balance.sparkTotalBalance === "number") {
          // 星火积分的到期时间 balance 接口不给，从入账流水推（失败不塌方）；
          // 流水是发放额，余额才是还没花掉的量：到期提示说的是某批还剩多少。
          const sparkExpiry = await readSparkExpiry(session, balance.sparkTotalBalance).catch(() => null)
          // 两个池子各管各的：星火积分只圈星火模型（models），用光只挡它们，
          // 不把整个账号判成用光；DeepSeek 等照扣通用积分照常路由（plugins#990）。
          // 圈不出模型时（全是限免）它挡不了谁，只显示。
          const sparkModels = sparkModelIds(provider?.models)
          windows.push({
            name: "星火积分",
            balance: balance.sparkTotalBalance,
            ...(sparkModels.length ? { aside: false, models: sparkModels } : { aside: true }),
            ...(sparkExpiry && balance.sparkTotalBalance > 0 ? sparkExpiry : {}),
          })
        }
        return {
          ...(membership?.planName ? { plan: membership.planName } : { plan: "AStudio" }),
          ...(shown ? named : membership?.uid != null ? { user: String(membership.uid) } : {}),
          ...(membership?.endTime ? { until: membership.endTime } : {}),
          windows,
        }
      },
      // 「每日登录积分」：pending 里的 DAILY_REWARD_DIALOG 是待领取的每日奖励，
      // 桌面端「知道了」按钮发 POST client-popups/complete。先读当日获得流水：
      // 已有 GRANT 行就 done、零写；没有才 complete 这一条弹窗，再以流水认定。
      async checkin(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        const session = await sessionFor(auth, getAuth)
        if (session === null) throw Object.assign(new Error(mismatchedSession), { signIn: "expired" })
        if (!session?.accountId) {
          return { outcome: "ineligible", message: "该账号只有模型凭据（无网页会话），无法执行每日登录签到" }
        }
        let config
        try {
          config = await studioJson("membership/plan-config", { session, fetchImpl, operation: "签到配置" })
        } catch (error) {
          if (error?.signIn === "expired") throw error
          return { outcome: "failed", message: error?.message ?? "签到配置读取失败" }
        }
        if (config?.dailyLoginEnabled === false) {
          return { outcome: "inactive", message: "当前没有每日登录积分活动" }
        }
        // 星火 7 天内到期时给签到消息加一句提醒（按北京时间算日历天，不是
        // 「剩不到 24 小时」）。提示的金额是那批还没花掉的量：余额摊到各批次上，
        // 先到期先扣（plugins#2076）。
        const expiryNote = async (sparkBalance) => {
          let total = sparkBalance
          if (total === undefined) {
            const balance = await readBalance(session).catch(() => null)
            total = balance?.sparkTotalBalance
          }
          const sparkExpiry = await readSparkExpiry(session, total).catch(() => null)
          if (!sparkExpiry) return ""
          const daysLeft = cstDayOf(Date.parse(sparkExpiry.runsOutAt)) - cstDayOf(nowMsImpl())
          if (daysLeft > 7) return ""
          return `；注意 ${sparkExpiry.runsOut} 星火积分${daysLeft <= 0 ? "今天" : ` ${daysLeft} 天内`}到期`
        }

        // 流水是唯一判据；读失败就没法证明结果，不猜。
        const readGrant = async () => {
          try {
            return { grant: await readDailyGrantLedger(session) }
          } catch (error) {
            if (error?.signIn === "expired") throw error
            return { error }
          }
        }
        // 按状态等入账：出现即收工，读失败或次数用完就停。
        const pollGrant = async (read) => {
          let result = await read()
          for (let attempt = 0; !result.error && !result.grant && attempt < CHECKIN_LEDGER_POLLS; attempt += 1) {
            await sleep(CHECKIN_LEDGER_POLL_MS)
            result = await read()
          }
          return result
        }
        const grantMessage = async (grant, via) => {
          const rawPoints = Number(grant.amount)
          const credit = Number.isFinite(rawPoints) && rawPoints > 0 ? rawPoints : 0
          return {
            ...(credit > 0 ? { credit } : {}),
            message: `每日登录积分 +${credit || "?"}（${via}，流水实证）${await expiryNote()}`,
          }
        }

        // 1) 流水优先：当日已有「每日登录赠送」GRANT 行 = 已发放。只读，零写。
        const first = await readGrant()
        if (first.error) {
          return { outcome: "failed", message: first.error?.message ?? "当日获得流水读取失败" }
        }
        if (first.grant) {
          return { outcome: "done", ...(await grantMessage(first.grant, "已发放")) }
        }

        // 2) 未发放：取 pending 里的每日奖励弹窗，只 complete 这一条。
        let popups
        try {
          popups = await readPopups(session)
        } catch (error) {
          if (error?.signIn === "expired") throw error
          return { outcome: "failed", message: error?.message ?? "每日奖励弹窗读取失败" }
        }
        const daily = pickDailyRewardPopup(popups)
        if (!daily) {
          // 没有待领取的每日奖励：不猜测、不写。
          return { outcome: "inactive", message: "当日没有待领取的每日登录积分" }
        }
        try {
          await completeDailyRewardPopup(session, daily)
        } catch (error) {
          if (error?.signIn === "expired") throw error
          return { outcome: "failed", message: `每日登录积分领取失败：${error?.message ?? "请求失败"}` }
        }

        // 3) 以流水认定：按状态轮询，流水一出现就收工；等不到才用完轮询次数。
        const after = await pollGrant(readGrant)
        if (after.error) {
          return { outcome: "failed", message: `已提交领取，但当日获得流水读取失败：${after.error?.message ?? "未知错误"}` }
        }
        if (after.grant) {
          return { outcome: "claimed", ...(await grantMessage(after.grant, "本次领取")) }
        }
        // complete 成功但流水没出现：不谎称已签，弹窗是否还在只用于说明原因。
        let stillPending = false
        try {
          stillPending = !!pickDailyRewardPopup(await readPopups(session))
        } catch (error) {
          if (error?.signIn === "expired") throw error
        }
        return {
          outcome: "failed",
          message: `已提交领取，${stillPending ? "每日奖励弹窗仍在等待" : "弹窗已关闭"}，但当日获得流水未出现`,
        }
      },
    },

    provider: {
      id: ID,
      // 按账号实时拉目录（模型、思考档位、限免标记都可能随账号/时间变）。
      async models(provider, { auth } = {}) {
        if (auth?.type !== "api" || !auth.key) return provider.models
        let res
        try {
          res = await fetchCatalog(auth.key, fetchImpl)
        } catch {
          // 网络失败保留原列表，与目录接口非 2xx 同待遇。
          return provider.models
        }
        if (res.status === 401 || res.status === 403) {
          throw Object.assign(new Error(`AStudio 拒绝了这份凭据（HTTP ${res.status}），请重新登录`), { signIn: "expired" })
        }
        if (!res.ok) return provider.models
        let body
        try {
          body = await res.json()
        } catch {
          throw new Error("AStudio 模型目录不是有效 JSON")
        }
        const list = body?.data?.models
        if (!Array.isArray(list) || list.some((m) => typeof m?.slug !== "string" || !m.slug)) {
          throw new Error("AStudio 模型目录格式异常")
        }
        const catalogSlugs = new Set(list.map((m) => m.slug))
        const rows = Object.fromEntries(
          list
            .filter((m) => m.visibility !== "hidden" && m.supported_in_api !== false)
            .map((m) => [m.slug, rowFromCatalogEntry(m)]),
        )
        if (!Object.keys(rows).length) throw new Error("AStudio 模型目录为空")
        // 目录里出现过这个名字（哪怕被 visibility/supported_in_api 过滤掉）就不再补位：
        // 下架或禁用是上游的明确表态，不能用补位表把它复活。
        for (const m of EXTRA_CATALOG) if (!catalogSlugs.has(m.slug)) rows[m.slug] = rowFromCatalogEntry(m)
        for (const [slug, row] of Object.entries(rows)) if (row?.limit?.context > 0) windowsById.set(slug, row.limit.context)
        return rows
      },
    },
  }
}

// 插件是唯一的导出函数；magpie 会把入口导出的每个函数都当插件调用，测试需要的
// 内部函数按社区约定放在 _internal 对象上。
export const AStudioPlugin = async ({ client } = {}) => createPlugin({ client })
export const _internal = {
  createPlugin,
  rowFromCatalogEntry,
  bootstrapRows,
  readDesktopCredential,
  probeDesktopCredential,
  waitForDesktopCredential,
  readFileOrNull,
  reasonOf,
  authResult,
  readAcodeConfigToken,
  registryDataRoots,
  buildCookieHeader,
  studioJson,
  exchangeModelToken,
  migrateModelCredential,
  uidFromModelToken,
  modelFetch,
  modelHeaders,
  NO_ORDER_HINT,
  CLIENT_TYPE,
  BILLING_MIGRATION_URL,
  MODEL_GATEWAY_BASE,
  MODEL_MANAGER_URL,
  STUDIO_API_BASE,
  STUDIO_VERSION,
  STUDIO_WEB_URL,
  OFFICIAL_SITE,
  DESKTOP_WAIT_MS,
  WEB_SIGNIN_WAIT_MS,
  BOOTSTRAP,
  EXTRA_CATALOG,
  sparkModelIds,
  ID,
}
