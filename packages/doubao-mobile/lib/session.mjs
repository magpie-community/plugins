/**
 * 豆包工作桌面会话。
 *
 * 关键事实：这套接口是给客户端自己用的，请求要靠四个东西才被认成「桌面端」——
 * 登录 Cookie、桌面端的查询参数（aid=1044603、channel、web_platform 等）、
 * 设备标识（device_id / web_id / tea_uuid），以及启动接口下发的 bot_id。
 * 少任何一个，服务端要么判 login invalid，要么报 common invalid param。
 */
import { ProviderError, upstreamError } from './errors.mjs'
import { parseModels, parseSsrModels, fallbackModels } from './models.mjs'
import { importDesktop } from './desktop.mjs'
import { loadAccount } from './vault.mjs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { request as httpsRequest } from 'node:https'
import { request as httpRequest } from 'node:http'

export const BASE = 'https://www.doubao.com'

/** 桌面端固定参数。
 *
 * aid 必须用 497858（网页/客户端共用的对话应用），不是 1044603——
 * 后者是另一条产品线，用它请求会拿不到工作版模型菜单。
 * web_platform 用 browser：实测网页版工作页就是这套参数，服务端照样
 * 下发了完整的 office 模型菜单。
 */
export const DESKTOP_PARAMS = {
  aid: '497858',
  real_aid: '497858',
  device_platform: 'web',
  doubao_device_platform: 'web',
  version_code: '20800',
  language: 'zh',
  samantha_web: '1',
  'use-olympus-account': '1',
  pkg_type: 'release_version',
  web_platform: 'browser',
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36'
// 工作任务请求在抓包里带的是桌面客户端 UA（SamanthaDoubao/<版本>）——沙箱执行那边
// 按这个标识认客户端。普通对话保持原来的浏览器 UA，避免改变既有行为。
const OFFICE_UA_SUFFIX = ' SamanthaDoubao/2.38.20'
export function userAgentFor(path, body) {
  const taskMode = Boolean(body?.option?.general_task_param)
  // 只在 /chat/completion 上切 UA：其它接口（额度、模型、会话清理）都保持原样
  const streaming = typeof path === 'string' && path.replace(/\/+$/, '').endsWith('/chat/completion')
  return streaming && taskMode ? `${UA}${OFFICE_UA_SUFFIX}` : UA
}

// 风控冷却时长。豆包的验证是按账号投的，用户不打开网页去验证就一直是拦着的，
// 所以这里宁可等久一点，也不要在冷却期内反复试探。
const CHALLENGE_COOLDOWN = 5 * 60_000

/**
 * session.ready() 之间隔多久才重读一次保管库。
 *
 * 重新登录（或换号）写的是保管库，已有的会话对象要重新 initialize() 一次才能
 * 用上新 Cookie。太长会让新 Cookie 迟迟不生效（原来是 60 秒），太短则每次请求都
 * 多打两路只读的身份接口。15 秒：重新登录后最多等这么久，正常连续请求时也不会
 * 每一条都去问上游。
 */
export const READY_TTL_MS = 15_000

/** 异步任务用的排队域。exclusive() 不写第二个参数就是普通对话所在的那个域。 */
export const TASK_LANE = 'task'
const DEFAULT_LANE = 'default'

/**
 * 两次对话请求之间的最小间隔。
 *
 * 普通对话：**默认 0（不限制）**——真实用户不会一秒打一次，人手问一句要几十秒，
 * 插件自己限速纯属多余，还会拖慢正常对话。
 *
 * 这个开关是给调试和批量验证用的：那种场景才会一秒连着发好几个请求，
 * 而密集请求正是豆包风控最敏感的特征，一旦进验证状态要等很久才恢复。
 * 调试验证时设 `DOUBAO_MIN_GAP_MS=10000` 之类，强制自己放慢。
 *
 * 任务域单独算：任务都是脚本一次接一次提交的，没有「人手」那层天然间隔，
 * 所以默认留 3 秒（`DOUBAO_TASK_MIN_GAP_MS` 可改，设 0 表示不限制）。
 */
function minGapMs(lane) {
  if (lane === TASK_LANE) {
    const task = Number(process.env.DOUBAO_TASK_MIN_GAP_MS)
    if (Number.isFinite(task) && task >= 0) return task
    return 3_000
  }
  const raw = Number(process.env.DOUBAO_MIN_GAP_MS)
  if (Number.isFinite(raw) && raw > 0) return raw
  return 0
}

/** 没有客户端时用的 bot_id 兜底值（豆包工作桌面端的默认助手） */
export const FALLBACK_BOT = '7338286299411103781'

/** 豆包工作客户端的默认数据目录 */
/**
 * 客户端 User Data 目录的候选位置。
 *
 * 豆包工作不同版本/不同渠道装的目录名不一样，实测见过 `Doubao` 和 `DoubaoWork`
 * 两种，还有可能装在 Roaming 下。只认死一个名字会让用户被迫手填路径，
 * 所以这里列出所有见过的位置，逐个试。
 */
export function userDataDirCandidates() {
  const home = homedir()
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    const roaming = process.env.APPDATA || join(home, 'AppData', 'Roaming')
    return [
      join(local, 'Doubao', 'User Data'),
      join(local, 'DoubaoWork', 'User Data'),
      join(roaming, 'Doubao', 'User Data'),
      join(roaming, 'DoubaoWork', 'User Data'),
    ]
  }
  if (process.platform === 'darwin') {
    const support = join(home, 'Library', 'Application Support')
    return [join(support, 'Doubao'), join(support, 'DoubaoWork')]
  }
  const config = process.env.XDG_CONFIG_HOME || join(home, '.config')
  return [join(config, 'Doubao'), join(config, 'DoubaoWork')]
}

/** 极简 cookie jar：豆包只在 doubao.com 下用，按域名后缀匹配即可 */
class Jar {
  constructor(cookies = []) { this.cookies = new Map() }
  static from(cookies) {
    const jar = new Jar()
    for (const cookie of cookies) {
      const key = `${cookie.domain}|${cookie.path || '/'}|${cookie.name}`
      jar.cookies.set(key, { ...cookie })
    }
    return jar
  }
  headerFor(url) {
    const host = new URL(url).hostname
    const now = Math.floor(Date.now() / 1000)
    const parts = []
    for (const cookie of this.cookies.values()) {
      const domain = cookie.domain.replace(/^\./, '')
      if (host !== domain && !host.endsWith(`.${domain}`)) continue
      if (cookie.expires && cookie.expires < now) continue
      parts.push(`${cookie.name}=${cookie.value}`)
    }
    return parts.join('; ')
  }
  absorb(url, setCookies) {
    const host = new URL(url).hostname
    for (const raw of setCookies) {
      const [pair, ...attrs] = raw.split(';')
      const index = pair.indexOf('=')
      if (index < 0) continue
      const name = pair.slice(0, index).trim()
      const value = pair.slice(index + 1).trim()
      if (!name) continue
      const cookie = { name, value, domain: host, path: '/', expires: 0, secure: true }
      for (const attr of attrs) {
        const [k, v = ''] = attr.split('=')
        const key = k.trim().toLowerCase()
        if (key === 'domain') cookie.domain = v.trim().replace(/^\./, '')
        else if (key === 'path') cookie.path = v.trim() || '/'
        else if (key === 'max-age') cookie.expires = Math.floor(Date.now() / 1000) + Number(v)
        else if (key === 'expires') { const t = Date.parse(v); if (!Number.isNaN(t)) cookie.expires = Math.floor(t / 1000) }
        else if (key === 'secure') cookie.secure = true
      }
      this.cookies.set(`${cookie.domain}|${cookie.path}|${cookie.name}`, cookie)
    }
  }
}

export class DesktopSession {
  constructor(binding, { fetcher, importer } = {}) {
    this.binding = binding
    // 显式注入的 fetcher（测试里注入假 fetch、或将来换传输）优先，走原有路径。
    // 没注入时 fetcher 仍是全局 fetch，但流式补全请求不再用它——Node 全局 fetch
    // 是 undici，默认 bodyTimeout 300s，会在插件自己的超时之前把静默的 SSE 流掐断
    // （办公任务服务端可能 70 分钟不吐 chunk）。见 requestStreaming。
    this.fetcher = fetcher ?? fetch
    this.fetcherInjected = fetcher !== undefined
    this.importer = importer
    this.readyAt = 0
    // 串行化：同一账号同一时刻只跑一个对话请求。
    // 并发打上游既容易触发风控，也会让会话清理错乱。
    //
    // 分两个排队域：普通对话走 default，异步任务走 task。两域各有自己的
    // 队尾与最小间隔，互不阻塞——一个跑 20 秒的任务不该把后到的对话堵在后面。
    // 域内仍然是严格串行，同一条 SSE 流内部的语义也没有任何变化。
    this.lanes = new Map()
    // inFlight / lastRequestAt 是全账号视角的计数与时刻（跨域），
    // 任务域的最小间隔也从这里取，保证两域交替发请求时整体不至于太密。
    this.inFlight = 0
    // 被豆包要求人工验证后，一段时间内不再打上游。
    // 风控是按账号+出口 IP 记的，验证没过之前每多打一次都可能让解除时间推后。
    this.challengeUntil = 0
  }

  /** 风控冷却中？返回剩余毫秒，0 表示可以请求 */
  challengeLeft() {
    return Math.max(0, this.challengeUntil - Date.now())
  }

  /** 记一次风控拦截，进入冷却 */
  noteChallenge(ms = CHALLENGE_COOLDOWN) {
    this.challengeUntil = Math.max(this.challengeUntil, Date.now() + ms)
    this.lastProbeAt = 0
  }

  /**
   * 冷却期内用只读接口探测服务端是否已放行，放行则提前清除冷却（Issue: 过验证后仍要等满 5 分钟）。
   * 约束：距上次探测至少 30 秒，避免变成每次请求都打上游、反而推后风控解除。
   * 探测用 /alice/user/launch（纯查询、不建会话、不消耗额度）。
   * @returns {Promise<boolean>} true 表示已放行，冷却已清除
   */
  async probeChallenge(signal) {
    if (!this.challengeUntil || Date.now() - (this.lastProbeAt ?? 0) < 30_000) return false
    this.lastProbeAt = Date.now()
    try {
      // 直接走底层 request，不经过 chat，只读 GET
      await this.json('/alice/user/launch', {}, signal)
      // 没抛 captcha，说明服务端已放行
      this.challengeUntil = 0
      return true
    } catch (error) {
      // 还没放行，把冷却至少再续 30 秒，避免每次都探。
      // 风控可能走 403 也可能走 429（Issue #22），两种都算「仍被挡」。
      if (error?.code === 'captcha_required' || error?.status === 403 || error?.status === 429) {
        this.challengeUntil = Math.max(this.challengeUntil, Date.now() + 30_000)
      }
      // 其他错误（网络抖动）不影响冷却判断
      return false
    }
  }

  /**
   * 排队执行一个对话请求，保证同账号同域串行，并强制两次请求之间的最小间隔。
   *
   * 域（lane）默认是普通对话那一个；异步任务传 TASK_LANE 走另一个域。
   * 两个域互不阻塞，但都记在同一个 lastRequestAt 上——间隔是「这个账号连着
   * 往外发了多密」，跨域看才不会被两个域各自算一遍绕过去。
   *
   * 任务域的最小间隔默认 3 秒：任务由脚本连续提交，没有正常对话那种天然间隔，
   * 而密集请求正是豆包风控最敏感的特征。见 minGapMs()。
   */
  async exclusive(task, lane = DEFAULT_LANE) {
    const tail = this.lanes.get(lane) ?? Promise.resolve()
    const run = tail.then(async () => {
      const gap = minGapMs(lane)
      const wait = (this.lastRequestAt ?? 0) + gap - Date.now()
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      this.inFlight++
      try {
        return await task()
      } finally {
        this.inFlight--
        this.lastRequestAt = Date.now()
      }
    })
    // 无论成败都要放行本域的下一个，否则一次失败会把该域永久堵死
    this.lanes.set(lane, run.then(() => undefined, () => undefined))
    return run
  }

  async ready(signal) {
    signal?.throwIfAborted()
    if (Date.now() - this.readyAt < READY_TTL_MS) return
    this.pending ??= this.initialize().finally(() => { this.pending = undefined })
    await this.pending
    signal?.throwIfAborted()
  }

  async load() {
    if (this.importer) return this.importer(this.binding)
    // 优先用保管库：客户端退出登录、切号、甚至卸载之后，已导入的账号照常可用。
    // 只有在没有 uid（首次导入）或保管库里没有这个账号时，才回去读客户端。
    if (this.binding.uid) {
      try {
        const saved = await loadAccount(this.binding.uid)
        return {
          profile: saved.profile || 'vault',
          cookies: saved.cookies,
          clientInfo: saved.clientInfo,
          clientVersion: saved.clientVersion,
        }
      } catch (error) {
        if (!this.binding.allowDesktopFallback) throw new ProviderError(
          `保管库里没有账号 ${this.binding.uid} 的凭据：${error.message}`, 401, 'credential_missing', { signIn: 'expired' },
        )
      }
    }
    // 用户手填了目录就只用那一个；否则把常见位置都试一遍，
    // 免得因为装了别的目录名就要求用户自己去翻路径。
    if (this.binding.userDataDir) {
      return importDesktop(this.binding.userDataDir, this.binding.profile || 'auto')
    }
    const failures = []
    for (const dir of userDataDirCandidates()) {
      try {
        return await importDesktop(dir, this.binding.profile || 'auto')
      } catch (error) {
        failures.push(`${dir}: ${error.message}`)
      }
    }
    throw new Error(
      '没找到豆包工作客户端的登录数据。已经试过这些位置：\n' +
      failures.map((line) => `  ${line}`).join('\n') +
      '\n\n两个办法：\n' +
      '  1. 先打开豆包工作客户端登录一次，插件只读它的本地配置，客户端不登录就没有可读的东西。\n' +
      '  2. 如果装了但路径不在这几个里，自己找一下：在资源管理器地址栏输入 %LOCALAPPDATA% 回车，' +
      '找名字带 Doubao 的文件夹，进去看有没有 User Data，有的话把那个完整路径填到「数据目录」。',
    )
  }

  async initialize() {
    const local = await this.load()
    this.jar = Jar.from(local.cookies)
    this.profile = local.profile
    this.clientVersion = local.clientVersion
    this.clientInfo = local.clientInfo

    // 身份与 launch 互相独立（uid 校验只用 identity，bot/设备标识只用 launch），
    // 并行发：线上实测两者各 ~0.8s，串行白白多等一轮。
    const [identity, launch] = await Promise.all([
      this.json('/passport/account/info/v2/', undefined, undefined, {
        account_sdk_source: 'web', sdk_version: '2.2.5',
      }),
      this.json('/alice/user/launch', {}),
    ])
    const uid = String(identity.user_id_str ?? identity.user_id ?? '')
    if (!uid || uid === '0' || identity.is_visitor_account) {
      throw new ProviderError('豆包工作的登录态已失效，请在客户端重新登录后重试。', 401, 'session_expired', { signIn: 'expired' })
    }
    if (this.binding.uid && this.binding.uid !== uid) {
      throw new ProviderError('豆包工作客户端已切换账号，请重新导入；绑定账号不会被静默替换。', 401, 'account_changed', { signIn: 'expired' })
    }
    const bot = String(launch.assistant_bot_id ?? '')
    // 用粘贴的 Cookie 登录时拿不到 bot_id，用约定的桌面端兜底值；
    // 装了客户端的话这里会是真值，两者都能被服务端接受。
    this.bot = /^[1-9]\d*$/.test(bot) ? bot : (this.binding.bot || FALLBACK_BOT)

    this.uid = uid
    this.launch = launch
    this.country = launch.country || ''
    this.name = identity.screen_name || identity.name || this.profile

    // 设备标识：粘贴 Cookie 时 clientInfo 字段是空的，而这些参数上游会校验。
    // launch 里带着服务端认可的值（在 config 下，不在顶层），用它补齐——比伪造稳定得多。
    //
    // web_id 和 device_id 用同一个值是对的：实测网页发出的 /chat/completion 里
    // device_id、web_id、tea_uuid 三项就是同一个数字。别的实现里有把两者分开的，
    // 那是客户端登录态的差异，不代表网页会话该分开。
    const launchWebId = String(launch.config?.web_id ?? launch.web_id ?? '')
    const launchTtwid = String(launch.config?.ttwid ?? launch.ttwid ?? '')
    if (/^[1-9]\d*$/.test(launchWebId)) {
      this.clientInfo ??= {}
      if (!this.clientInfo.webId) this.clientInfo.webId = launchWebId
      if (!this.clientInfo.deviceId) this.clientInfo.deviceId = launchWebId
      if (!this.clientInfo.teaUuid) this.clientInfo.teaUuid = launchWebId
    }
    if (launchTtwid) {
      this.clientInfo ??= {}
      this.clientInfo.ttwid = launchTtwid
    }

    this.readyAt = Date.now()
  }

  buildUrl(path, params = {}) {
    const url = new URL(path, BASE)
    if (url.origin !== BASE) throw new Error('请求主机不匹配。')
    const client = this.clientInfo
    url.search = new URLSearchParams({
      ...DESKTOP_PARAMS,
      ...(this.paramsOverride ?? {}),
      ...(this.clientVersion ? { pc_version: this.clientVersion, doubao_pc_version: this.clientVersion } : {}),
      ...(client ? {
        web_id: client.webId, device_id: client.deviceId, tea_uuid: client.teaUuid,
        // fp 用 Cookie 里真实的 s_v_web_id，拿不到就不发。
        // 之前这里拼的是 `verify_${deviceId}`，那是个假指纹——服务端给的指纹
        // 有自己的结构（verify_<id>_<随机串>），拼一个假的反而更像脚本。
        ...(client.fingerprint ? { fp: client.fingerprint } : {}),
        // ttwid 由 launch 下发，和 Cookie 里那份一致；不带它会少一个服务端认的身份。
        ...(client.ttwid ? { ttwid: client.ttwid } : {}),
        tz_name: Intl.DateTimeFormat().resolvedOptions().timeZone,
      } : {}),
      ...(this.country ? { region: this.country, sys_region: this.country } : {}),
      ...params,
    }).toString()
    return url
  }

  async request(path, body, signal, params = {}, extraHeaders = {}, timeoutMs = 180_000) {
    const url = this.buildUrl(path, params)
    // 超时信号覆盖「拿到响应头」这一段；组合后既受调用方 signal 约束，也受本地超时约束。
    const timeout = AbortSignal.timeout(timeoutMs)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    const streamingCompletion = !this.fetcherInjected && isCompletionStream(path)
    // 流式补全（/chat/completion）用 node:https 自建传输：只有调用方的 signal 能结束
    // 响应体的读取，不受全局 fetch（undici）的 bodyTimeout 限制。其它请求、以及注入了
    // fetcher 的测试，全部走原有 fetch 路径，行为不变。
    const response = streamingCompletion
      ? await this.requestStreaming(url, body, requestSignal, extraHeaders)
      : await this.fetcher(url, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: requestSignal,
        headers: buildHeaders(this.jar, url, body, path, extraHeaders),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    const setCookies = response.headers.getSetCookie?.() ?? []
    if (setCookies.length) this.jar.absorb(url.href, setCookies)
    if (!response.ok) {
      const type = response.headers.get('content-type') || ''
      const payload = type.includes('json') ? await response.json().catch(() => ({})) : { message: (await response.text()).slice(0, 300) }
      const error = upstreamError(payload, response.status)
      // 签到那侧要按豆包自己的业务码分支，把原始码带出去
      error.upstreamCode = payload?.error?.code ?? payload?.error_code ?? payload?.code
      if (error.signIn) this.readyAt = 0
      throw error
    }
    return response
  }

  /**
   * 用 node:https / node:http 发一个流式请求，并把 IncomingMessage 包成标准 Response。
   *
   * 为什么不用全局 fetch：Node 的全局 fetch 是 undici，bodyTimeout 默认 300s——
   * 拿响应头后到读完响应体这段由它管；只要 300s 没有新 chunk 就抛 TypeError: terminated。
   * 豆包办公任务的服务端沙箱可能几分钟甚至 70 分钟不吐 chunk，而插件自己的超时是
   * 6 小时，所以必须在插件超时生效前不被 undici 掐掉。node:https 的 socket 没有
   * 任何默认数据静默超时，读取完全由这里的 `signal` 决定，正好对上需求。
   *
   * 返回的 Response 保持上游依赖的全部契约：status/ok、headers.get('content-type')、
   * headers.getSetCookie()（供 request() 吸收 Set-Cookie）、body.getReader()（供
   * lib/stream.mjs 读取）。响应体在 `signal` 中止时以 AbortError 结束，
   * 连接提前关闭时以错误结束，readDoubao 会正常把错误抛出来而不是永久挂起。
   */
  requestStreaming(url, body, signal, extraHeaders) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason ?? new DOMException('This operation was aborted', 'AbortError'))
        return
      }
      const target = new URL(url.href)
      const secure = target.protocol === 'https:'
      if (!secure && target.protocol !== 'http:') {
        reject(new Error(`不支持的协议：${target.protocol}`))
        return
      }
      const payload = body === undefined ? undefined : JSON.stringify(body)
      const headers = buildHeaders(this.jar, target, body, target.pathname, extraHeaders)
      if (payload !== undefined) headers['Content-Length'] = Buffer.byteLength(payload)

      const transport = secure ? httpsRequest : httpRequest
      let settled = false
      let response
      const req = transport({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (secure ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: body === undefined ? 'GET' : 'POST',
        headers,
        // redirect: 'error' 语义：不跟随跳转，交给下面判断成错误
        // （node:https 默认就不跟随，这里显式说明，避免以后误加跟随逻辑）
      })

      // 一个 signal 中止监听，同时负责「还没出响应就中止」和「读完响应体之后中止」两种情形。
      // 中止原因优先用 signal.reason（AbortSignal.timeout 给 TimeoutError，外部 abort 给
      // AbortError），把它透传给底层连接，body 流据此以正确的错误类型结束。
      const abortReason = () => signal.reason ?? new DOMException('This operation was aborted', 'AbortError')
      const onAbort = () => {
        const reason = abortReason()
        req.destroy(reason)
        response?.destroy(reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const cleanup = () => signal.removeEventListener('abort', onAbort)

      req.on('error', (error) => {
        if (settled) { response?.destroy(error); return }
        settled = true
        cleanup()
        reject(error)
      })

      req.on('response', (incoming) => {
        response = incoming
        // 3xx 是唯一可能的「到达响应但不应继续」的分支；把连接放掉，按非 ok 处理。
        // 其它状态（含非 2xx）都照常交给调用方：非 ok 的错误路径在 request() 里。
        if (incoming.statusCode >= 300 && incoming.statusCode < 400) {
          settled = true
          cleanup()
          incoming.resume()
          const location = incoming.headers.location
          reject(new ProviderError(
            `上游返回了重定向（${incoming.statusCode}），已按 redirect:error 处理${location ? `：${location}` : '。'}`,
            502, 'unexpected_redirect',
          ))
          return
        }
        settled = true

        const responseHeaders = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value === undefined) continue
          if (Array.isArray(value)) for (const one of value) responseHeaders.append(name, one)
          else responseHeaders.set(name, String(value))
        }
        // undici 的 Headers 会丢掉 Set-Cookie 的重复项；request():370 依赖
        // getSetCookie() 拿到每一条来写 cookie jar。用原始 headers 的 set-cookie
        //（node 会把多条合并成数组或逗号串）重灌一次，保证数量正确。
        responseHeaders.getSetCookie = () => splitSetCookie(incoming.headers['set-cookie'])

        let closed = false
        const stream = new ReadableStream({
          start(controller) {
            const finish = (error) => {
              if (closed) return
              closed = true
              cleanup()
              if (error) { try { controller.error(error) } catch { /* 已结束 */ } }
              else { try { controller.close() } catch { /* 已结束 */ } }
            }
            incoming.on('data', (chunk) => {
              try { controller.enqueue(chunk instanceof Uint8Array ? chunk : Buffer.from(chunk)) }
              catch { /* 流已被取消，忽略迟到数据 */ }
            })
            incoming.on('end', () => finish())
            incoming.on('error', (error) => finish(error))
            // 客户端 signal 中止：底层连接被 destroy(reason)，这里把同一个 reason 抛给 body。
            // （若对端先断，error 会先带着真实网络错误到达，不会重复触发。）
            incoming.on('aborted', () => finish(abortReason()))
            // 连接在读完 body 之前被对端关闭：aborted 不一定触发，这里兜一个
            incoming.on('close', () => {
              if (!incoming.complete && !closed) finish(abortReason())
            })
          },
          cancel(reason) {
            // 消费方（如 sseResponse 的 cancel）主动放弃读取：关掉底层连接即可。
            cleanup()
            incoming.destroy(reason instanceof Error ? reason : undefined)
          },
        })

        resolve(new Response(stream, { status: incoming.statusCode, statusText: incoming.statusMessage, headers: responseHeaders }))
      })

      if (payload !== undefined) req.write(payload)
      req.end()
    })
  }

  async json(path, body, signal, params) {
    const response = await this.request(path, body, signal, params)
    const text = await response.text()
    let result
    try { result = JSON.parse(text) }
    catch { throw new ProviderError(`豆包返回的不是 JSON：${text.slice(0, 200)}`, 502, 'invalid_response') }
    if ((result.code !== undefined && result.code !== 0) || (result.message === 'error')) {
      const payload = result.data?.error_code !== undefined ? result.data : result
      const error = upstreamError(payload)
      error.upstreamCode = payload?.error_code ?? payload?.code
      throw error
    }
    if (!result.data) throw new ProviderError('豆包响应缺少 data 字段。', 502, 'invalid_response')
    return result.data
  }

  /** 模型菜单（按账号缓存 300 秒；在线拿不到就用内置基线） */
  async models(signal, force = false) {
    await this.ready(signal)
    if (!force && this.catalog && Date.now() - this.catalogAt < 300_000) return this.catalog

    // 先试在线接口。真正带多模型的那份数据由网页 SSR loader 取，
    // 这个接口通常只返回 entry_list；落空后再取 /chat 的 HTML 解析 SSR。
    // 两者都失败才用基线。失败后 10 分钟内不再重试，避免每次都白打请求。
    if (!force && this.modelsFailedAt && Date.now() - this.modelsFailedAt < 600_000 && this.catalog) {
      return this.catalog
    }
    // brief_list 与 /chat 互相独立，并行发：线上实测两者各 ~1.7s，
    // 串行是 models() 3.4s 的全部来源。signIn 错误仍照原样抛出
    //（brief 的优先，与串行时先遇到它的顺序一致），其他错误各自忽略。
    const [briefResult, chatResult] = await Promise.allSettled([
      this.json('/alice/slot/action_bar_v3/brief_list', {
        language_code: 'zh',
        bot_id: this.bot,
      }, signal).then(parseModels),
      this.request('/chat', undefined, signal, {}, { Accept: 'text/html' })
        .then(async (response) => parseSsrModels(await response.text())),
    ])
    if (briefResult.status === 'rejected' && briefResult.reason?.signIn) throw briefResult.reason
    if (chatResult.status === 'rejected' && chatResult.reason?.signIn) throw chatResult.reason
    let catalog = briefResult.status === 'fulfilled' ? briefResult.value : undefined
    const ssr = chatResult.status === 'fulfilled' ? chatResult.value : undefined
    let source = 'live'
    if (ssr) source = 'ssr'
    // SSR 那份按账号类型给：订阅账号能拿到 Qwen 那几档，飞书账号只有自动和 2.1 Lite
    // （飞书没有 office 的 model_list）。直接替换会让飞书账号的模型从 9 个掉到 2 个，
    // 所以和基线取并集，只增不减，谁的账号都不会变少。
    const baseline = fallbackModels()
    catalog = mergeCatalogs(catalog, ssr, baseline)
    if (catalog.size <= baseline.size) {
      // SSR 没带来新模型（飞书号、免费号都这样），对外仍算基线
      if (!catalog.size) this.modelsFailedAt = Date.now()
      source = ssr ? 'live' : 'baseline'
    }
    // 记下 SSR 给了几档，账号类型不同差得很多（实测订阅号 13 条、飞书号 3 条）。
    // 只用于诊断，不参与选模型。
    this.ssrSize = ssr?.size ?? 0
    this.catalogSource = source
    this.catalog = catalog
    this.catalogAt = Date.now()
    return catalog
  }
}

/** /chat/completion 才走流式传输——只有它读的是长连接 SSE 响应体。 */
function isCompletionStream(path) {
  return typeof path === 'string' && path.replace(/\/+$/, '').endsWith('/chat/completion')
}

/** 组装请求头；fetch 路径与 node:https 路径共用，保证两边逐字段一致。 */
function buildHeaders(jar, url, body, path, extraHeaders) {
  return {
    'Content-Type': 'application/json',
    'Agw-Js-Conv': 'str',
    Origin: BASE,
    Referer: `${BASE}/`,
    'User-Agent': userAgentFor(path, body),
    Cookie: jar.headerFor(url.href),
    ...extraHeaders,
  }
}

/**
 * 把 node 的 set-cookie 头拆成数组。
 * node 通常给数组；单条时可能给字符串；某些组合下会是逗号拼接的字符串。
 * 用 Headers.getSetCookie 语义（每条一项）暴露给 request() 的 jar 吸收逻辑。
 */
function splitSetCookie(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  // 单条 Set-Cookie 里也可能带逗号（Expires=Wed, 21 Oct ...），不能盲目按逗号切。
  // node 在有多条时才拼成字符串，这里按 "名字=" 边界回溯切分，稳妥且够用。
  const out = []
  let start = 0
  const re = /,\s*(?=[^=;,\s]+=[^;]*;)/g
  let match
  while ((match = re.exec(raw)) !== null) {
    out.push(raw.slice(start, match.index))
    start = match.index + match[0].length
  }
  out.push(raw.slice(start))
  return out.map((one) => one.trim()).filter(Boolean)
}

/** 按顺序合并几份模型表，先出现的优先，只增不减；全空返回 null */
function mergeCatalogs(...catalogs) {
  const merged = new Map()
  for (const one of catalogs) {
    if (!one) continue
    for (const [key, entry] of one) if (!merged.has(key)) merged.set(key, entry)
  }
  return merged.size ? merged : null
}

export const _internal = { Jar, splitSetCookie }
