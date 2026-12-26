import { browserInstallations, browserName } from "./browser-runtime.mjs"
/**
 * 书生·端砚 TokenPlan for OpenCode and magpie.
 *
 * 一个账号两套凭据：
 *   - `uaa-token`（网页控制台登录态）读墨点：余额、5h/7d 窗口、墨点包；
 *   - `TOKENPLAN_API_KEY` 调模型（OpenAI Chat Completions）。
 *
 * 为什么要插件：直接接 API 只回 token usage，不回墨点余额；余额在控制台
 * 的 /api/tokenplan/v1/credits/* 里，需要网页登录态。插件替 magpie 持有
 * 这份登录态，把余额画成账户卡。
 *
 * provider id 是 `intern-inkstone`，不是 `intern` / `sensenova`：那些是别的
 * 产品或用户自己的 custom provider，本插件不与之冲突。
 */

import {
  ENDPOINTS,
  cleanDetail,
  fingerprint,
  normalizeApiKey,
  probeApiKey,
  apiModels,
  publicModels,
  creditsBalance,
  creditPackages,
  usersValidate,
  freeGrant,
} from "./lib/protocol.mjs"
import { DECISION_MODEL_ID, bootModels, createCatalog, decisionModel, liveRowsOf, mergeModel, publicRowsOf } from "./lib/models.mjs"
import { systemOneFetch } from "./lib/decision.mjs"
import { cardOf } from "./lib/quota.mjs"
import { deleteKeyByName, ensureKey, pruneKeys } from "./lib/keys.mjs"
import { precheckImages, rewriteBodyChanged, rewriteBodyObj, translateError } from "./lib/preflight.mjs"
import {
  browserCandidates,
  openCdpConsole,
  waitForToken,
  jwtExp,
  readUaaToken,
  requireBrowser,
  renewSession,
  signInWithBrowser,
  tokenFresh,
} from "./lib/browser.mjs"

const PROVIDER_ID = "intern-inkstone"
const NPM = "@ai-sdk/openai-compatible"
const NAME = "书生·端砚"
const EARLY_MS = 10 * 60_000
const QUOTA_TTL_MS = 60_000
const DEFAULT_LOGIN_TIMEOUT_MS = 8 * 60_000
// After a silent renewal fails, the account's next one waits: 15 minutes,
// then twice as long after each failure in a row, up to 4 hours. A renewal
// that finds the SSO session gone waits for the user's next sign-in.
const RENEW_BACKOFF_MS = 15 * 60_000
const RENEW_BACKOFF_MAX_MS = 4 * 60 * 60_000

const apiBase = () => ENDPOINTS.api

/**
 * 模型请求的 fetch 包装：预检（超限本地拒、宿主可切换）→ 改写（补 detail、
 * 剥无效参数）→ 真发 → 错误翻译（端砚的图片错误宿主读不对，见 preflight.mjs）。
 * 只认 chat/completions 和 models 两个端点；别的原样透传。
 */
const urlOf = (input) => (typeof input === "string" ? input : input instanceof URL ? input.href : input?.url ?? "")
const pathOf = (url) => {
  try {
    return new URL(url).pathname
  } catch {
    return String(url ?? "").split(/[?#]/)[0]
  }
}

function chatFetch(log = () => {}, apiKey = "") {
  const upstream = (...args) => globalThis.fetch(...args)
  return async (input, init = {}) => {
    const url = urlOf(input)
    const pathname = pathOf(url)
    const method = (init.method ?? (typeof input === "object" && input !== null ? input?.method : undefined) ?? "GET").toUpperCase()
    // 决策（System One）：magpie 把决策请求发到 {baseURL}/systemone，由 lib/decision.mjs 转给端砚。
    if (pathname.endsWith("/systemone") && method === "POST") return systemOneFetch(input, init, apiKey)
    const isChat = pathname.includes("/chat/completions") && method === "POST"
    if (!isChat) return upstream(input, init)
    // N2: a Request whose body is not JSON is read (its stream is consumed by
    // text()) and must be handed back, or upstream(input, init) sends a spent
    // body. A plain string/ArrayBuffer body needs no such thing.
    const isRequest = typeof input === "object" && input !== null && !(input instanceof URL) && typeof input?.text === "function" && init.body === undefined
    const raw = init.body
    let text = ""
    if (typeof raw === "string") text = raw
    else if (raw instanceof ArrayBuffer) text = new TextDecoder().decode(raw)
    else if (ArrayBuffer.isView(raw)) text = new TextDecoder().decode(raw)
    else if (isRequest) text = await input.text()
    if (isRequest) {
      // 第三轮 review blocking 1：Request 的流已被 text() 读掉，url/method/
      // headers/signal 必须由 init 显式携带——宿主进程里可能有别的 fetch 包装
      // 层只读 (url, init)（catpaw 的泄漏，#877），一个不带 method 的重挂
      // body 会被它当成 GET 发出去（"GET/HEAD cannot have body"）。
      // ...init 在后：调用方显式给的设置仍然优先。
      init = { method: input.method, headers: input.headers, signal: input.signal, ...init }
    }
    if (text) {
      // 解析一次，预检与改写共用同一个对象（近 40MB 的 body 解析两遍是浪费）
      let body
      try {
        body = JSON.parse(text)
      } catch {
        body = null
      }
      if (body) {
        // ①预检：超限不发请求，直接给宿主认得的"换下家"形状。
        const refusal = precheckImages(body)
        if (refusal) {
          return new Response(refusal.body, {
            status: refusal.status,
            headers: { "content-type": "application/json" },
          })
        }
        // ②③改写：补 detail、剥无效参数。一字未动就保留原字节（review N1，
        // 不再无条件重新序列化）；改过才原地改写后重新序列化，并删掉过期的
        // content-length，避免与新字节长度不符。
        const rewritten = rewriteBodyObj(body)
        if (rewriteBodyChanged(rewritten)) {
          const headers = new Headers(init.headers)
          headers.delete("content-length")
          init = { ...init, headers, body: JSON.stringify(rewritten) }
        }
      }
    }
    // N2: 若是 Request 且上面没重挂 body，把读到的字节原样交回去。
    if (isRequest && init.body === undefined) init = { ...init, body: text }
    // 真发。Request 时 url 也一起显式化（不再传被读空的对象）。
    const res = await upstream(isRequest ? input.url : input, init)
    // ④错误翻译：translateError 只处理 400/502，其它错误原样透传避免多余缓冲。
    if (res.status === 400 || res.status === 502) {
      let said = ""
      let readErr = null
      try {
        said = await res.text()
      } catch (e) {
        readErr = e
      }
      const headers = new Headers(res.headers)
      // res.text() 已完成解压与解码，重建 Response 时必须去掉压缩/长度/分块头，
      // 否则调用方会按 gzip/br 二次解压纯文本或按旧长度截断。
      headers.delete("content-encoding")
      headers.delete("content-length")
      headers.delete("transfer-encoding")
      if (readErr) {
        const why = cleanDetail(readErr?.message ?? readErr)
        log("warn", `inkstone: failed to read HTTP ${res.status} response body (${why})`)
        headers.set("content-type", "application/json")
        return new Response(JSON.stringify({ error: { message: `InkStone HTTP ${res.status}: response body could not be read (${why})` } }), {
          status: res.status,
          statusText: res.statusText,
          headers,
        })
      }
      const translated = translateError(res.status, said, log)
      if (translated) {
        return new Response(translated.body, {
          status: translated.status,
          headers: { "content-type": "application/json" },
        })
      }
      // 没翻译就还回去：body 只能读一次，用读到的重建（已剥压缩/长度头）。
      return new Response(said, { status: res.status, statusText: res.statusText, headers })
    }
    return res
  }
}

const optNum = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback)

/** 第一个非空候选（trim 后）：`??` 会放过空串，这里不会。 */
function firstNonEmpty(...values) {
  for (const v of values) {
    const s = String(v ?? "").trim()
    if (s) return s
  }
  return ""
}

/**
 * 粘贴框里的"裸 token"是否看起来像 token：不含空白/分号、长度 ≥ 8、
 * 等号只出现在末尾（base64 padding），且不是 `uaa-token` 这种 cookie 名。
 * 整串 cookie 交给 readUaaToken；这条只收单值，防止把别的 cookie 存进来。
 */
function looksLikeToken(raw) {
  const s = String(raw ?? "").trim()
  if (s.length < 8) return false
  if (/\s|;/.test(s)) return false
  if (/^uaa-token$/i.test(s)) return false
  // "a=b" 是 cookie 形态；"abc==" 是 base64 padding，允许。
  if (/=[^=]/.test(s)) return false
  return true
}

function maskUser(value) {
  const s = String(value ?? "").trim()
  if (!s) return ""
  if (/^\d{11}$/.test(s)) return `${s.slice(0, 3)}****${s.slice(-4)}`
  if (/^[^@\s]+@[^@\s]+$/.test(s)) {
    const [local, domain] = s.split("@")
    return `${local.slice(0, 1)}***@${domain}`
  }
  return s
}

function browserSelectEntries(paths) {
  return browserInstallations(paths).map(({ path, label }) => ({ value: path, hint: path, label }))
}

export async function InkStoneAuthPlugin({ client, magpie } = {}, options = {}) {
  // The three switches live in the provider editor (auth.options below) and
  // are read at the moment they matter — sign-in reads create/prune, renewal
  // reads keep — so flipping one applies without a re-sign-in. A factory
  // option of the same name is the fallback for hosts and tests without the
  // host's option read.
  const opt = (key, fallback) => {
    try {
      const v = magpie?.option?.(PROVIDER_ID, key)
      if (typeof v === "boolean") return v
    } catch {
      /* older host */
    }
    if (typeof options?.[key] === "boolean") return options[key]
    return fallback
  }
  const createKeyOn = () => opt("create_key", true)
  const pruneOn = () => opt("prune_keys", true)
  const keepSignInOn = () => opt("keep_sign_in", true)
  const loginTimeoutMs = optNum(options.loginTimeoutMs, DEFAULT_LOGIN_TIMEOUT_MS)
  // an injection point for tests (the fake browser has no window title to
  // poll): hosts never pass it, so the real window-title wait always runs
  const waitForLogin = typeof options.waitForLogin === "function" ? options.waitForLogin : undefined
  const quotaTtlMs = optNum(options.quotaTtlMs, QUOTA_TTL_MS)
  const browserPath = typeof options.browser === "string" && options.browser.trim() ? options.browser.trim() : undefined
  // test hook: the browsers this machine has, in place of the real lookup
  const browserList = typeof options.browserCandidates === "function" ? options.browserCandidates : undefined
  // test hooks: the silent renewal in place of the headless browser, and the
  // clock the renewal holds are timed by
  const renewSessionFn = typeof options.renewSession === "function" ? options.renewSession : renewSession
  const signInWithBrowserFn = typeof options.signInWithBrowser === "function" ? options.signInWithBrowser : signInWithBrowser
  const endpoint = process.env.INKSTONE_BROWSER_CDP?.trim()
  const consoleURL = `${ENDPOINTS.console}/token-plan/home`
  const now = typeof options.now === "function" ? options.now : Date.now

  const log = (level, message) => {
    try {
      // 兼顾 (level, message) 和单参 (message) 两种调用。
      const text = message === undefined ? String(level ?? "") : String(message ?? "")
      const lvl = message === undefined ? "info" : String(level ?? "info")
      client?.app?.log?.({ body: { service: PROVIDER_ID, level: lvl, message: cleanDetail(text) } })
    } catch {
      /* logging is best effort */
    }
  }

  const catalog = createCatalog({
    fetchLive: async (key) => liveRowsOf(await apiModels(key)),
    fetchMeta: async () => publicRowsOf(await publicModels()),
  })

  // Caches are keyed by the credential that answered, never module-global:
  // two accounts must not read each other's credits or model lists.
  const quotaCache = new Map() // uaa token -> { at, value }
  const renewing = new Map() // account -> in-flight renew promise
  // account -> { sign, gone, until, fails }: why its silent renewal doesn't
  // open a browser now. sign is the console token the account had when the
  // renewal failed; a new one (a sign-in, a pasted token) ends the hold.
  const held = new Map()

  const apiKeyOf = (auth) => {
    if (!auth) return ""
    const raw = auth.type === "api" ? (auth.key ?? "") : (auth.apiKey ?? auth.access ?? "")
    return normalizeApiKey(raw)
  }
  // The browser sign-in is saved as an oauth entry with the token at the top
  // level. magpie saves an "api" method's answers under metadata instead:
  // {type: "api", key, metadata: {apiKey, uaaToken}} (host.js save(), #826).
  const TOKEN_FIELDS = ["uaaToken", "uaa_token", "consoleToken"]
  const tokenField = (o) => TOKEN_FIELDS.find((k) => typeof o?.[k] === "string" && o[k].trim())
  const uaaTokenOf = (auth) => {
    const top = tokenField(auth)
    if (top) return auth[top].trim()
    const md = tokenField(auth?.metadata)
    return md ? auth.metadata[md].trim() : ""
  }
  /** A renewed token goes where the entry kept its token, so the entry keeps its shape. */
  const putToken = (auth, token) => {
    if (!tokenField(auth) && tokenField(auth?.metadata)) auth.metadata[tokenField(auth.metadata)] = token
    else auth[tokenField(auth) ?? "uaaToken"] = token
    return auth
  }
  const usernameOf = (auth) =>
    String(
      firstNonEmpty(auth?.username, auth?.accountId, auth?.email, auth?.metadata?.username, auth?.metadata?.accountId, auth?.metadata?.email) ?? "",
    ).trim()

  const save = async (auth) => {
    if (typeof client?.auth?.set !== "function") return false
    try {
      const result = await client.auth.set({ path: { id: PROVIDER_ID }, body: auth })
      return !result?.error && result?.data !== false
    } catch {
      return false
    }
  }

  // 桶键用凭据指纹而不是显示名：两个账号可能同名，凭据不会。
  const bucketOf = (auth) => auth.metadata?.browserContextId
    ? fingerprint(JSON.stringify([auth.accountId, auth.metadata.browserContextId, uaaTokenOf(auth)]))
    : fingerprint(apiKeyOf(auth) || uaaTokenOf(auth) || JSON.stringify(auth))
  /** The account's hold, while it holds: none once its console token changed. */
  const holdOf = (auth) => {
    const bucket = bucketOf(auth)
    const h = held.get(bucket)
    if (!h) return null
    if (h.sign !== uaaTokenOf(auth)) {
      held.delete(bucket)
      return null
    }
    return h
  }
  /**
   * Hold the account's next silent renewal. "gone" waits for a sign-in;
   * "early" (the console's token is still valid but ends soon) waits for
   * that token's end; a failure backs off, longer each time in a row.
   */
  const hold = (auth, sign, reason, until = 0) => {
    const bucket = bucketOf(auth)
    if (reason === "gone") {
      held.set(bucket, { sign, gone: true, until: Infinity, fails: 0 })
      log("warn", "inkstone: the console session is gone; no browser is opened for this account until it signs in again")
      return
    }
    const fails = reason === "early" ? (held.get(bucket)?.fails ?? 0) : (held.get(bucket)?.fails ?? 0) + 1
    const wait = reason === "early" ? Math.max(0, until - now()) : Math.min(RENEW_BACKOFF_MS * 2 ** (fails - 1), RENEW_BACKOFF_MAX_MS)
    held.set(bucket, { sign, gone: false, until: now() + wait, fails })
    log("info", reason === "early"
      ? `inkstone: the console token ends in ${Math.round(wait / 60_000)} min; no silent renewal until then`
      : `inkstone: silent renewal failed; the next one waits ${Math.round(wait / 60_000)} min`)
  }

  // Display names and pasted model keys can be shared by unrelated console users.
  const consoleId = data => {
    const user = firstNonEmpty(data?.uid, data?.user_id, data?.id, data?.phone, data?.email)
    if (!user || user.includes("*")) throw new Error("InkStone did not confirm the console identity")
    return `inkstone-${fingerprint(user)}`
  }
  const tryConsoleId = (data) => {
    try {
      return consoleId(data)
    } catch {
      return ""
    }
  }
  const consoleIdOf = (auth) => firstNonEmpty(auth?.consoleId, auth?.metadata?.consoleId)

  async function renewCdp(auth, getAuth, before) {
    const browserContextId = auth.metadata?.browserContextId
    if (!endpoint || !browserContextId || !before || !auth.accountId) return { token: "", reason: "unavailable" }
    let session, keep = false
    try {
      session = await openCdpConsole({ endpoint, browserContextId, before, url: consoleURL })
      const token = await waitForToken(session, { timeoutMs: Math.min(loginTimeoutMs, 20000), want: t => t !== before })
      const { data } = await usersValidate(token)
      if (consoleId(data) !== auth.accountId) return { token: "", reason: "gone" }
      const current = await getAuth()
      if (current?.accountId !== auth.accountId || current.metadata?.browserContextId !== browserContextId ||
          apiKeyOf(current) !== apiKeyOf(auth) || uaaTokenOf(current) !== before) return { token: "", reason: "stale" }
      const next = putToken({ ...current, metadata: { ...current.metadata, browserContextId: session.browserContextId } }, token)
      if (!await save(next)) return { token: "", reason: "failed" }
      keep = true
      return { token, reason: "" }
    } catch {
      return { token: "", reason: "failed" }
    } finally {
      await session?.close(keep).catch(() => {})
    }
  }

  /**
   * 静默续期（单飞，按账号分桶）：保留的 SSO 会话还在，就换一张新的 uaa-token。
   * 失败后按账号退避，会话没了就停到重新登录（AlanWang1027713 on X：会话
   * 过期后每次额度刷新都开一次 headless 浏览器，40 分钟 23 次）。
   */
  const renew = async (auth, getAuth) => {
    if (!keepSignInOn()) return ""
    const bucket = bucketOf(auth)
    const inflight = renewing.get(bucket)
    if (inflight) return inflight
    const h = holdOf(auth)
    if (h && (h.gone || now() < h.until)) return ""
    const sign = uaaTokenOf(auth)
    const flight = (async () => {
      try {
        if (auth.metadata?.browserContextId != null) {
          const { token, reason } = await renewCdp(auth, getAuth, sign)
          if (token) held.delete(bucket)
          else if (reason === "gone") hold(auth, sign, "gone")
          else if (reason === "failed") hold(auth, sign, "failed")
          return token
        }
        const { token, reason } = await renewSessionFn({ browserPath: auth?.metadata?.browser || browserPath, log })
        if (!token) {
          // no profile or a sign-in in progress opened no browser: nothing to hold
          if (reason !== "no-profile" && reason !== "busy") hold(auth, sign, reason === "gone" ? "gone" : "failed")
          return ""
        }
        // the console handed back the token the account has: its session
        // didn't issue a new one. While that token still works, try again
        // when it ends; once it has ended, the session is gone.
        if (token === sign) {
          const exp = jwtExp(token)
          if (exp > now()) hold(auth, sign, "early", exp)
          else hold(auth, sign, "gone")
          return ""
        }
        // 同一个 profile 可能同时开着另一个账号的会话：续期回来的 token 必须
        // 经 users/validate 核对归属，校验失败一律失败关闭，绝不跳过校验把未
        // 核实 token 写进当前账号。优先比对稳定 consoleId（防同名串号），老记
        // 录无 consoleId 时兼容比对 username。
        const expectedConsoleId = consoleIdOf(auth)
        const expecting = firstNonEmpty(usernameOf(auth))
        if (expectedConsoleId || expecting) {
          let holder
          try {
            holder = await usersValidate(token)
          } catch (e) {
            log("warn", `inkstone: could not verify the renewed session holder (${cleanDetail(e?.message ?? e)}); holding renewal`)
            hold(auth, sign, "failed")
            return ""
          }
          const holderData = holder?.data ?? {}
          const holderName = firstNonEmpty(
            holderData.name, holderData.username, holderData.nickname, holderData.phone, holderData.email,
          )
          const how = auth?.source === "manual" || auth?.metadata?.source === "manual"
            ? `this account was signed in by paste and has no browser session of its own`
            : `the shared browser profile now holds the other account's sign-in`
          if (expectedConsoleId) {
            const holderId = tryConsoleId(holderData)
            if (!holderId) {
              log("warn", "inkstone: users/validate did not confirm a stable console identity; holding renewal")
              hold(auth, sign, "failed")
              return ""
            }
            if (holderId !== expectedConsoleId) {
              log(
                "warn",
                `inkstone: the renewed session belongs to ${maskUser(holderName) || holderId}, not ${maskUser(expecting) || expectedConsoleId} — ${how}; sign in again for this account`,
              )
              hold(auth, sign, "gone")
              return ""
            }
          } else {
            if (!holderName) {
              log("warn", "inkstone: users/validate returned no account identity; holding renewal")
              hold(auth, sign, "failed")
              return ""
            }
            if (holderName !== expecting) {
              log(
                "warn",
                `inkstone: the renewed session belongs to ${maskUser(holderName)}, not ${maskUser(expecting)} — ${how}; sign in again for this account`,
              )
              hold(auth, sign, "gone")
              return ""
            }
          }
        }
        // 保存前复核当前最新凭据：若用户在无头浏览器运行期间重新登录或粘贴了新
        // token，绝不用旧快照把新凭据覆盖回去；克隆写入并校验 save() 返回值。
        const current = typeof getAuth === "function" ? await getAuth().catch(() => null) : null
        if (current) {
          if (
            apiKeyOf(current) !== apiKeyOf(auth) ||
            uaaTokenOf(current) !== sign ||
            (auth.accountId && current.accountId && current.accountId !== auth.accountId)
          ) {
            return ""
          }
        }
        const next = putToken(structuredClone(current ?? auth), token)
        if (!await save(next)) {
          log("warn", "inkstone: saving the renewed console token failed; holding renewal")
          hold(auth, sign, "failed")
          return ""
        }
        held.delete(bucket)
        // a new token that is already near its end is used, and the next
        // renewal waits for that end rather than coming with every read
        if (!tokenFresh(token, EARLY_MS, now())) hold(next, token, "early", jwtExp(token))
        return token
      } finally {
        renewing.delete(bucket)
      }
    })()
    renewing.set(bucket, flight)
    return flight
  }

  const ensureFreshToken = async (auth, getAuth) => {
    const token = uaaTokenOf(auth)
    if (!token) return ""
    if (tokenFresh(token, EARLY_MS, now())) return token
    log("info", "inkstone: console token is near expiry; renewing silently")
    return (await renew(auth, getAuth)) || token
  }

  const sessionExpired = () => ({
    plan: "墨点计划 (Token Plan)",
    windows: [],
    error: "console session expired; sign in again to see ink credits",
    signIn: "kept",
  })

  const readQuota = async (getAuth, auth, depth = 0) => {
    let token = await ensureFreshToken(auth, getAuth)
    if (!token) {
      return {
        plan: "墨点计划 (Token Plan)",
        windows: [],
        error: "Sign in through the browser (or paste a console uaa-token) to see ink credits.",
        signIn: "kept",
      }
    }

    // the session is gone and its token has ended: no request can succeed
    // until the user signs in again
    if (holdOf(auth)?.gone && !tokenFresh(token, 0, now())) return sessionExpired()

    const cached = quotaCache.get(token)
    if (cached && Date.now() - cached.at < quotaTtlMs) return cached.value

    const [balanceRes, packagesRes, userRes] = await Promise.allSettled([
      creditsBalance(token),
      creditPackages(token, { query: { status: "all", page: 1, page_size: 50 } }),
      usersValidate(token),
    ])

    if (balanceRes.status === "rejected") {
      const status = balanceRes.reason?.status
      if (status === 403) {
        return {
          plan: "墨点计划 (Token Plan)",
          windows: [],
          error: "TokenPlan account disabled in the console",
          signIn: "kept",
        }
      }
      if (status === 401) {
        // 整次额度读取只允许一次续期重试：同一枚过期 token 反复续期没有意义。
        if (depth < 1) {
          const fresh = await getAuth()
          const next = uaaTokenOf(fresh)
          if (next && next !== token) return await readQuota(getAuth, fresh, depth + 1)
          const renewed = await renew(auth, getAuth)
          if (renewed && renewed !== token) return await readQuota(getAuth, putToken(structuredClone(auth), renewed), depth + 1)
        }
        return sessionExpired()
      }
      return {
        plan: "墨点计划 (Token Plan)",
        windows: [],
        error: cleanDetail(`credit balance: ${balanceRes.reason?.message ?? balanceRes.reason}`),
        signIn: "kept",
      }
    }

    const balance = balanceRes.value?.data ?? {}
    const packages = packagesRes.status === "fulfilled" ? packagesRes.value?.data : null
    const userData = userRes.status === "fulfilled" ? userRes.value?.data : null
    const errors = []
    if (packagesRes.status === "rejected")
      errors.push(`credit packs: ${cleanDetail(packagesRes.reason?.message ?? packagesRes.reason)}`)
    if (userRes.status === "rejected") errors.push(`account: ${cleanDetail(userRes.reason?.message ?? userRes.reason)}`)

    const user = maskUser(firstNonEmpty(userData?.phone, userData?.name, userData?.username, userData?.nickname, usernameOf(auth)))
    const value = cardOf({ balance, packages, user, errors })
    // 包读取失败但余额成功：余额本身仍是真数据，只把包明细的错误挂上。
    quotaCache.set(token, { at: Date.now(), value })
    if (quotaCache.size > 8) quotaCache.clear()
    return value
  }

  const declareModels = () => {
    const declared = {}
    for (const [id, m] of Object.entries(bootModels())) declared[id] = m
    declared[DECISION_MODEL_ID] = decisionModel()
    return declared
  }

  /**
   * 浏览器选择 prompt 的 options：本机真实存在的浏览器（Edge 优先），
   * 测试注入的 browserList 优先；一个都没有就退回机器默认查找。
   */
  const browserSelectOptions = endpoint ? undefined : (() => {
    try {
      const list = browserList ? browserList() : browserCandidates()
      if (Array.isArray(list) && list.length) {
        return browserSelectEntries(list)
      }
    } catch {
      /* fall through to machine default */
    }
    return undefined
  })()

  // One browser -> no prompt: the host draws a button per option and would
  // only offer the single choice again. Two or more -> the user picks which
  // one; none -> the host would map an undefined options list, and
  // authorize's "none is installed" error is the message worth showing.
  const browserPrompt = Array.isArray(browserSelectOptions) && browserSelectOptions.length >= 2
    ? [{ type: "select", key: "browser", message: "Which browser should open for the sign-in?", options: browserSelectOptions }]
    : []

  /**
   * 两个浏览器登录方式共用的 authorize：display 与候选浏览器的预检、
   * 开窗指令、回调里的建 Key。差别只在粘贴的 Key（第一个方式为空）。
   */
  const browserAuthorize = (pasted, chosenBrowser) => {
    const exe = typeof chosenBrowser === "string" && chosenBrowser.trim() ? chosenBrowser.trim() : browserPath
    if (!endpoint && process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      return {
        type: "failed",
        error:
          'The browser sign-in needs a display, and this machine has none. Sign in with "API key only", or with "API key + console token" to also get the ink-credit card.',
      }
    }
    if (!endpoint) {
      try {
        // an empty list fails here, before the host is told a window opened
        requireBrowser(exe, browserList ? { candidates: browserList } : undefined)
      } catch (e) {
        return { type: "failed", error: cleanDetail(e?.message ?? e) }
      }
    }
    // The browser work runs in the callback: the host's authorize call
    // has a short deadline, while a sign-in can take minutes.
    return {
      url: "",
      opened: true,
      instructions: endpoint
        ? "请在外部 Chromium 的独立标签页中登录 InkStone 控制台。验证通过后标签页会自动关闭。"
        : process.platform === "win32"
          ? "A browser window opens on the InkStone console. Sign in there (password, SMS or QR code); the plugin reads the completed sign-in by itself and closes the window. You do not need to close it. After the sign-in the plugin creates an ink-* API key on your account — the plaintext is shown once, and the plugin keeps it for you."
          : "A browser window opens on the InkStone console. Sign in there (password, SMS or QR code); the plugin watches the profile's cookie store and closes the window itself within about half a minute of the console session landing (Chrome writes cookies to disk on a timer) — you can leave the window open. After the sign-in the plugin creates an ink-* API key on your account — the plaintext is shown once, and the plugin keeps it for you.",
      method: "auto",
      async callback(_code, { signal } = {}) {
        let token, session, keep = false
        try {
          if (endpoint) {
            session = await openCdpConsole({ endpoint, url: consoleURL })
            token = await waitForToken(session, { timeoutMs: loginTimeoutMs, signal })
          } else {
            token = await signInWithBrowserFn({
              browserPath: exe,
              keepSignIn: keepSignInOn(),
              timeoutMs: loginTimeoutMs,
              waitForLogin: typeof waitForLogin === "function" ? waitForLogin : undefined,
              signal,
              log,
            })
          }
          const user = await usersValidate(token).catch(() => null)
          const data = user?.data ?? {}
          const username = firstNonEmpty(data.name, data.username, data.nickname, data.phone, data.email)
          const stableId = tryConsoleId(data)
          const accountIdent = session ? consoleId(data) : username || `anon-${fingerprint(token).slice(0, 8)}`
          const isCancelled = async () => Boolean(signal?.aborted) || (session ? !(await session.pages()).length : false)
          if (await isCancelled()) return { type: "failed", error: "the sign-in was cancelled" }
          let createdKeyName = ""
          const apiKey = await ensureKey(token, accountIdent, {
            apiKey: pasted,
            create: createKeyOn(),
            prune: pruneOn(),
            log,
            onCreated: (name) => {
              createdKeyName = name
            },
          })
          if (await isCancelled()) {
            if (createdKeyName) await deleteKeyByName(token, createdKeyName, log)
            return { type: "failed", error: "the sign-in was cancelled" }
          }
          const result = {
            type: "success",
            access: apiKey,
            refresh: "",
            expires: 0,
            apiKey,
            uaaToken: token,
            accountId: session ? accountIdent : username || `inkstone-${fingerprint(apiKey)}`,
            username,
            source: "browser",
            ...(stableId ? { consoleId: stableId } : {}),
          }
          if (session) {
            result.metadata = { browserContextId: session.browserContextId }
            keep = keepSignInOn()
          } else if (exe) result.metadata = { browser: exe }
          return result
        } catch (e) {
          if (e?.cancelled) return { type: "failed", error: "the sign-in was cancelled" }
          return { type: "failed", error: cleanDetail(`InkStone sign-in: ${e?.message ?? e}`) }
        } finally {
          await session?.close(keep).catch(() => {})
        }
      },
    }
  }



  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      const p = (cfg.provider[PROVIDER_ID] ??= {})
      p.name ??= NAME
      p.npm ??= NPM
      p.api ??= apiBase()
      p.decide = true
      p.models = { ...declareModels(), ...(p.models ?? {}) }
    },

    provider: {
      id: PROVIDER_ID,

      async models(provider, { auth } = {}) {
        const declared =
          provider?.models && Object.keys(provider.models).length > 0 ? provider.models : declareModels()
        if (!auth) return declared
        const key = apiKeyOf(auth)
        if (!key) return {}
        try {
          const rows = await catalog.forKey(key)
          if (!rows.length) return {}
          // Prices come from the public models page each time, read again
          // after its 10 minutes, not from the key's list (kept 6 hours), so
          // a price the console changes reaches the rate within minutes. A
          // failed read keeps the last one it had (or the list's own).
          const metas = await catalog.meta().catch(() => [])
          const byId = new Map(metas.map((m) => [m.id, m]))
          const models = rows.map((r) => [r.id, byId.has(r.id) ? mergeModel(r.live, byId.get(r.id)) ?? r.model : r.model])
          return { ...Object.fromEntries(models), [DECISION_MODEL_ID]: decisionModel(byId.get(DECISION_MODEL_ID)) }
        } catch (e) {
          // A refused key calls nothing; a failed read keeps the known set.
          if (e?.refused || e?.status === 401 || e?.status === 403) return {}
          log("warn", `inkstone: keeping the declared models (${e?.message ?? e})`)
          // not the account's list: magpie keeps the one it had, and the
          // models picked from it, over these (Symbol.for("magpie.fellBack"))
          return Object.defineProperty({ ...declared }, Symbol.for("magpie.fellBack"), { value: true })
        }
      },
    },

    auth: {
      provider: PROVIDER_ID,

      options: [
        {
          key: "create_key",
          label: "Create an API key on browser sign-in",
          description:
            "After a browser sign-in, create a TokenPlan API key on the account if none was pasted. The plaintext is shown once, so the plugin keeps it. (Key limit: 10 per account).",
          labels: {
            zh: "浏览器登录后创建 API Key",
            "zh-TW": "瀏覽器登入後建立 API Key",
            ja: "ブラウザーサインイン後にAPIキーを作成",
            de: "Nach dem Browser-Login ein API-Key erstellen",
          },
          descriptions: {
            zh: "浏览器登录时若输入框留空，就为账号新建一把 TokenPlan API Key（不检查本机已有；上限 10 把）。明文只显示一次，插件会保存它。",
            "zh-TW": "瀏覽器登入時若輸入框留空，就為帳號建立一把 TokenPlan API Key（不檢查本機已有；上限 10 把）。明文只顯示一次，外掛會保存它。",
            ja: "ブラウザーサインイン時に入力欄が空なら、アカウントに新しいTokenPlan APIキーを作成します（上限10個）。平文は一度だけ表示されるため保存します。",
            de: "Wird beim Browser-Login kein Key eingefügt, wird ein neuer TokenPlan-API-Key für das Konto erstellt (Limit: 10). Der Klartext wird nur einmal angezeigt und gespeichert.",
          },
          default: true,
        },
        {
          key: "prune_keys",
          label: "Prune old inkstone API keys",
          description:
            "Keep the newest two ink-<host>-<account>-* keys and delete older ones on this machine. The key created on this sign-in is always kept; manual keys, and keys whose creation time cannot be read, are never deleted.",
          labels: {
            zh: "清理旧的端砚 API Key",
            "zh-TW": "清理舊的端硯 API Key",
            ja: "古いInkStone APIキーを整理",
            de: "Alte InkStone-API-Keys entfernen",
          },
          descriptions: {
            zh: "保留本机最新的两个 ink-<host>-<account>-* 密钥，删除更早的。本次登录创建的密钥始终保留；手动创建的、或无法读取创建时间的密钥绝不删除。",
            "zh-TW": "保留本機最新的兩個 ink-<host>-<account>-* 金鑰，刪除較舊的。本次登入建立的金鑰始終保留；手動建立的、或無法讀取建立時間的金鑰絕不刪除。",
            ja: "このマシン上の最新2つの ink-<host>-<account>-* キーだけを残し、古いものを削除します。今回のサインインで作成したキーは必ず残ります。手動で作成したキーと作成時刻を読み取れないキーは削除しません。",
            de: "Behält die zwei neuesten ink-<host>-<account>-* Keys und löscht ältere. Der bei dieser Anmeldung erstellte Key bleibt immer erhalten; manuelle Keys und Keys ohne lesbare Erstellungszeit werden nie gelöscht.",
          },
          confirm:
            "Old ink-<host>-<account>-* keys on this machine will be deleted; manual keys, unreadable keys and the key from this sign-in are kept.",
          confirms: {
            zh: "将删除本机旧的 ink-<host>-<account>-* 密钥；手动创建的密钥和本次登录创建的密钥会保留。",
            "zh-TW": "將刪除本機舊的 ink-<host>-<account>-* 金鑰；手動建立的金鑰和本次登入建立的金鑰會保留。",
            ja: "このマシン上の古い ink-<host>-<account>-* キーを削除します。手動で作成したキーと今回のサインインで作成したキーは残します。",
            de: "Alte ink-<host>-<account>-* Keys werden gelöscht; manuell erstellte Keys und der bei dieser Anmeldung erstellte Key bleiben erhalten.",
          },
          default: true,
        },
        {
          key: "keep_sign_in",
          label: "Keep a browser profile for silent renewal",
          description:
            "Keep a dedicated browser profile with the console session, so an about-to-expire uaa-token is renewed headlessly. Off: a one-off profile is deleted after each login and an expired token needs a manual sign-in.",
          labels: {
            zh: "保留浏览器配置用于静默续期",
            "zh-TW": "保留瀏覽器設定用於靜默續期",
            ja: "サイレント更新用にブラウザープロファイルを保持",
            de: "Browser-Profil für stilles Erneuern behalten",
          },
          descriptions: {
            zh: "保留包含控制台会话的专用浏览器配置，以便 uaa-token 即将过期时无头续期。关闭后，每次登录后删除一次性配置，过期 token 需手动重新登录。",
            "zh-TW": "保留包含控制台工作階段的專用瀏覽器設定，以便 uaa-token 即將過期時無痕續期。關閉後，每次登入後刪除一次性的設定，過期 token 需手動重新登入。",
            ja: "コンソールセッションを保存した専用ブラウザープロファイルを保持し、uaa-token の期限直前にヘッドレスで更新します。無効にすると、ログインごとに一時プロファイルを削除し、期限切れトークンは手動で再サインインが必要です。",
            de: "Behält ein eigenes Browser-Profil mit der Konsolen-Session, damit ein bald ablaufender uaa-token headless erneuert wird. Aus: einmaliges Profil wird nach jeder Anmeldung gelöscht; ein abgelaufener Token erfordert eine manuelle Anmeldung.",
          },
          default: true,
        },
      ],

      methods: [
        {
          type: "oauth",
          label: "Browser sign-in (ink credits + creates an API key)",
          /**
           * 选一个本机浏览器来登录（Edge 优先）；第二个浏览器方式也会问。
           * 两个方式都保留：第一个登录后自动建 Key，第二个可粘贴已有 Key。
           */
          prompts: browserPrompt,
          authorize(inputs) {
            return browserAuthorize("", inputs?.browser)
          },
        },
        {
          type: "oauth",
          label: "Browser sign-in + reuse an existing API key",
          /**
           * 浏览器登录前可粘贴已有 Key（留空则自动新建）。两个浏览器方式
           * 都会先问用哪个浏览器；这个多问一个可选的 Key。
           */
          prompts: [
            ...browserPrompt,
            {
              type: "password",
              key: "apiKey",
              required: false, // empty means "create one after the browser sign-in"
              message: "Leave empty to sign in in a browser (paste an existing key to reuse it)",
              placeholder: "sk-...",
              validate: (v) => {
                const s = String(v ?? "").trim()
                return s === "" || s.startsWith("sk-") ? undefined : "the key starts with sk-"
              },
            },
          ],
          authorize(inputs) {
            return browserAuthorize(normalizeApiKey(inputs?.apiKey), inputs?.browser)
          },
        },
        {
          type: "api",
          label: "API key only (models, no ink-credit card)",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "TokenPlan API key (console → 科研模型 → API Key)",
              placeholder: "sk-...",
              validate: (v) => (normalizeApiKey(v) ? undefined : "API key is required"),
            },
          ],
          async authorize(inputs) {
            const key = normalizeApiKey(inputs?.apiKey)
            if (!key) return { type: "failed", error: "API key is required" }
            try {
              await probeApiKey(key)
            } catch (e) {
              if (e?.status === 401 || e?.status === 403) return { type: "failed", error: cleanDetail(e.message) }
              log("warn", `inkstone: API key probe did not finish (${e?.message ?? e})`)
            }
            return {
              type: "success",
              key,
              accountId: `inkstone-${fingerprint(key)}`,
              source: "api",
            }
          },
        },
        {
          type: "api",
          label: "API key + console token (models + ink-credit card)",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "TokenPlan API key",
              placeholder: "sk-...",
              validate: (v) => (normalizeApiKey(v) ? undefined : "API key is required"),
            },
            {
              type: "password",
              key: "uaaToken",
              message: "Console uaa-token (paste just the token value, or the full \"uaa-token=…\" cookie entry)",
              validate: (v) => (String(v ?? "").trim() ? undefined : "console token is required"),
            },
          ],
          async authorize(inputs) {
            const key = normalizeApiKey(inputs?.apiKey)
            // 用户可能粘贴整串 document.cookie，也可能只粘 token 本身：
            // 前者取 uaa-token 的值；后者必须是看起来像 token 的单个裸值。
            // 其余（含别的 cookie 但没有 uaa-token）一律拒绝，绝不整串存进凭据库。
            const raw = String(inputs?.uaaToken ?? "").trim()
            const bare = looksLikeToken(raw) ? raw : ""
            const token = readUaaToken(raw) || bare
            if (!key) return { type: "failed", error: "API key is required" }
            if (!token) {
              return {
                type: "failed",
                error: 'could not read a uaa-token from that string — paste just the token value or the full "uaa-token=…" cookie entry',
              }
            }
            try {
              await probeApiKey(key)
            } catch (e) {
              if (e?.status === 401 || e?.status === 403) return { type: "failed", error: cleanDetail(e.message) }
              log("warn", `inkstone: API key probe did not finish (${e?.message ?? e})`)
            }
            try {
              const user = await usersValidate(token)
              const data = user?.data ?? {}
              const stableId = tryConsoleId(data)
              const accountId = firstNonEmpty(data.name, data.username, data.nickname, data.phone, data.email, `inkstone-${fingerprint(key)}`)
              const username = firstNonEmpty(data.name, data.username)
              // 粘贴的 token 没有浏览器 SSO 会话：续期 profile 不被这个账号
              // 认领（那需要真实登录），它也不会有静默续期——续期 profile
              // 里装的是「最后一次浏览器登录」的账号，这个账号的续期核对会
              // 如实读到别人并 hold(gone)。token 本身 20 天有效，到期重登。
              // 这里把话说在前头，别让用户以为粘贴完就能自动续。
              log(
                "info",
                `inkstone: ${maskUser(username || accountId)} signed in by paste — no browser session, no silent renewal for this account; the token works until it expires${username ? " (the renewal profile still serves the last browser sign-in)" : ""}`,
              )
              return {
                type: "success",
                key,
                uaaToken: token,
                accountId,
                username,
                source: "manual",
                ...(stableId ? { consoleId: stableId } : {}),
                // magpie keeps an api method's answers as metadata, and this
                // metadata over them: the token read out of the paste, never
                // the whole pasted cookie string (#826)
                metadata: { apiKey: key, uaaToken: token, accountId, username, source: "manual", ...(stableId ? { consoleId: stableId } : {}) },
              }
            } catch (e) {
              return { type: "failed", error: cleanDetail(`console token: ${e?.message ?? e}`) }
            }
          },
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth()
        const key = apiKeyOf(auth)
        if (!key) return {}
        return { baseURL: apiBase(), apiKey: key, fetch: chatFetch(log, key) }
      },

      /**
       * 控制台首页会自动POST这个接口领月免费墨点（幂等）。
       * 交给 magpie 的 checkin 钩子：是否每天执行由用户在设置里开启，
       * 插件不再抢着替用户领、也不再四处轮询；需要重试交给 magpie。
       */
      async checkin(getAuth) {
        const auth = await getAuth?.()
        if (!auth) return { outcome: "failed", message: "sign in again" }
        const token = await ensureFreshToken(auth, getAuth)
        if (!token) return { outcome: "failed", message: "sign in again" }
        // Renewal can fall back to the old token while it is still valid (#2472).
        if (!tokenFresh(token, 0, now())) {
          return { outcome: "failed", message: "InkStone console session expired. Sign in again to claim free credits." }
        }
        try {
          const res = await freeGrant(token)
          // 控制台前端明确检查 has_received：为 true 表示已领到。
          // 为 false 是平台这次没有发放，原因在 grant_check.reason（控制台读
          // 同样的字段）。这是账号的状态，不是出错：报 ineligible，magpie 第二天
          // 再问，不再每 30 分钟重试（#2878，一个账号四天失败了 17 次）。
          if (res?.data?.has_received === false) {
            const reason = res.data.grant_check?.reason
            const why = typeof reason === "string" ? cleanDetail(reason).trim().slice(0, 200) : ""
            return { outcome: "ineligible", message: "InkStone gave this account no free credits" + (why ? `: ${why}` : ". Its console doesn't say why.") }
          }
          return { outcome: "done" }
        } catch (e) {
          // -15900: 未绑定手机号。
          if (e?.code === -15900) {
            return { outcome: "ineligible", message: "Bind a phone number in the InkStone console to claim free credits." }
          }
          // 宿主的 checkin 路径不读 signIn（只有 auth.refresh 读）：过期就在这里
          // 如实报 failed，30 分钟后 magpie 重试，续期由 usage/refresh 链路负责。
          return { outcome: "failed", message: cleanDetail(e?.message ?? e) }
        }
      },

      async usage(getAuth) {
        const auth = await getAuth()
        if (!auth) return { error: "not signed in" }
        return await readQuota(getAuth, auth)
      },
    },
  }
}

/** Tests point ENDPOINTS at a local fake and replace the browser. */
export const _internal = {
  ENDPOINTS,
  PROVIDER_ID,
  NPM,
  browserName,
}

