import {
  createInfinallSession,
  parseCookieInput,
  cookieValue,
  accountFingerprint,
  identifyEmail,
  verifyEmailCode,
  parseGoogleCredential,
  loginWithGoogle,
  parseHandoffInput,
} from './lib/auth.mjs'
import { handleChatCompletions, handleModels } from './lib/handler.mjs'
import { listModels } from './lib/client.mjs'
import { DEFAULT_CHAT_MODELS } from './lib/protocol.mjs'
import { infinallUsage } from './lib/usage.mjs'
import { browserSignIn, INFINALL_LOGIN } from './lib/browser.mjs'
import { readChromeInfinallCookie } from './lib/chrome-cookies.mjs'

const PROVIDER = 'infinall'
const BASE = 'https://app.infinall.ai/magpie-infinall/v1'

const BASE_MODEL = {
  limit: { context: 128000, output: 8192 },
  tool_call: false,
  api: { url: BASE, npm: '@ai-sdk/openai-compatible' },
  capabilities: {
    temperature: true,
    reasoning: true,
    attachment: true,
    toolcall: false,
    input: { text: true, image: true, audio: false, video: false, pdf: false },
    output: { text: true },
    interleaved: false,
  },
}

function requestUrl(input) {
  try {
    return input instanceof Request ? new URL(input.url) : new URL(String(input))
  } catch {
    return null
  }
}

async function readBody(input, init) {
  let raw = init?.body
  if (raw == null && input instanceof Request) raw = await input.text()
  if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) raw = new TextDecoder().decode(raw)
  if (typeof raw !== 'string') raw = raw == null ? '' : String(raw)
  return JSON.parse(raw || '{}')
}

function headerOf(input, init, name) {
  try {
    const own = init?.headers ? new Headers(init.headers).get(name) : null
    return own ?? (input instanceof Request ? input.headers.get(name) : null) ?? undefined
  } catch {
    return undefined
  }
}

function sessionKeyFor(auth) {
  const cookie = String(auth?.metadata?.cookie ?? '')
  const seed = cookie || String(auth?.key ?? auth?.access ?? '')
  return `cookie-${accountFingerprint(seed)}`
}

function makeSessionFor(auth, opts) {
  return createInfinallSession({
    auth,
    options: {
      apiOrigin: opts.apiOrigin,
      appOrigin: opts.appOrigin,
      chatOrigin: opts.chatOrigin,
      workspaceId: opts.workspaceId,
      userAgent: opts.userAgent,
      fetchImpl: opts.fetchImpl,
    },
  })
}

function makeFetch(auth, opts) {
  const session = makeSessionFor(auth, opts)
  return async function infinallFetch(input, init) {
    const url = requestUrl(input)
    const path = url?.pathname ?? ''
    if (/\/models\/?$/.test(path) && (init?.method ?? 'GET').toUpperCase() === 'GET') {
      try {
        const live = await listModels(session, { signal: init?.signal })
        const rows = Array.isArray(live) ? live : []
        const models = rows.map((m) => ({ id: m.id, name: m.name, provider: m.provider })).filter((m) => m.id)
        return handleModels(models.length ? models : DEFAULT_CHAT_MODELS)
      } catch {
        return handleModels(DEFAULT_CHAT_MODELS)
      }
    }
    if (!/\/chat\/completions\/?$/.test(path)) {
      return new Response(JSON.stringify({ error: { message: `infinall 插件只支持 chat/completions（收到 ${path}）`, type: 'invalid_request_error' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
    let body
    try {
      body = await readBody(input, init)
    } catch {
      return new Response(JSON.stringify({ error: { message: 'request body must be JSON', type: 'invalid_request_error' } }), { status: 400, headers: { 'content-type': 'application/json' } })
    }
    const sessionKey = ['x-magpie-session', 'session_id', 'x-session-id', 'x-session-affinity', 'x-client-request-id', 'x-thread-id', 'x-conversation-id']
      .map((n) => headerOf(input, init, n))
      .find((v) => typeof v === 'string' && v.trim())
    try {
      await session.token({ signal: init?.signal })
      return await handleChatCompletions({
        body,
        session,
        sessionKey: sessionKey ? `${sessionKeyFor(auth)}:${sessionKey}` : undefined,
        effortHeader: headerOf(input, init, 'x-magpie-effort'),
        options: opts,
        signal: init?.signal,
      })
    } catch (e) {
      const status = e?.status && e.status >= 400 && e.status < 600 ? e.status : e?.kind === 'auth' ? 401 : 502
      return new Response(JSON.stringify({ error: { message: String(e?.message ?? e), type: e?.kind === 'auth' ? 'authentication_error' : e?.kind === 'quota' ? 'rate_limit_error' : 'api_error', code: status } }), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    }
  }
}

function authResultForCookie(cookie, workspaceId = '') {
  const session = cookieValue(cookie, 'infinall_session') || cookie
  const key = `cookie-${accountFingerprint(session)}`
  return {
    type: 'success',
    key,
    metadata: {
      mode: 'cookie',
      cookie,
      ...(workspaceId ? { workspaceId } : {}),
    },
  }
}

function authResultForToken(token, workspaceId = '') {
  return {
    type: 'success',
    key: `token-${accountFingerprint(token)}`,
    metadata: {
      mode: 'token',
      token,
      ...(workspaceId ? { workspaceId } : {}),
    },
  }
}

function sessionAuth(auth) {
  if (auth?.type === 'api' && auth?.key) {
    if (auth?.metadata?.mode === 'cookie' || auth?.metadata?.cookie) return auth
    return { ...auth, metadata: { ...(auth.metadata || {}), token: auth.key } }
  }
  if (auth?.type === 'oauth' && auth?.access) return { type: 'api', key: auth.access, metadata: { ...(auth.metadata || {}), token: auth.access } }
  return auth
}

function directSession(auth, opts) {
  const normalized = sessionAuth(auth)
  if (normalized?.type === 'api' && normalized?.metadata?.cookie) {
    return makeSessionFor(normalized, opts)
  }
  if (normalized?.type === 'api' && normalized?.metadata?.token && !normalized?.metadata?.cookie) {
    return createInfinallSession({
      auth: { type: 'oauth', access: normalized.metadata.token, metadata: normalized.metadata },
      options: opts,
    })
  }
  return makeSessionFor(normalized, opts)
}

function normalizeOriginForOptions(opts) {
  return String(opts.apiOrigin || 'https://api.infinall.ai').replace(/\/+$/, '')
}

function fetchImplFor(opts) {
  return opts.fetchImpl ?? ((...args) => globalThis.fetch(...args))
}

function loginSessionKeyForEmail(email) {
  return `email-${accountFingerprint(String(email || '').trim().toLowerCase())}`
}

function resultForEmailLogin({ email, token, cookie, workspaceId = '' }) {
  // Prefer the durable session cookie when verify sets one; the accessToken is
  // only a fallback because it cannot be refreshed server-side by the plugin.
  if (cookie) {
    return {
      type: 'success',
      key: loginSessionKeyForEmail(email),
      metadata: {
        mode: 'cookie',
        cookie,
        login: 'email-code',
        email,
        ...(workspaceId ? { workspaceId } : {}),
      },
    }
  }
  return {
    type: 'success',
    key: loginSessionKeyForEmail(email),
    metadata: {
      mode: 'token',
      token,
      login: 'email-code',
      email,
      ...(workspaceId ? { workspaceId } : {}),
    },
  }
}

function resultForGoogleLogin({ token, cookie, workspaceId = '' }) {
  const seed = cookie || token
  const base = {
    type: 'success',
    key: `google-${accountFingerprint(seed)}`,
    metadata: {
      login: 'google',
      ...(workspaceId ? { workspaceId } : {}),
    },
  }
  if (cookie) return { ...base, metadata: { ...base.metadata, mode: 'cookie', cookie } }
  return { ...base, metadata: { ...base.metadata, mode: 'token', token } }
}

function describeVerifyError(e) {
  return String(e?.message ?? e).slice(0, 300)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function isNoChromeSessionError(e) {
  return /没有找到 Infinall 登录态/.test(String(e?.message ?? e))
}

async function readChromeCookieWithWait(opts, { signal, timeoutMs = 5 * 60_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  for (;;) {
    try {
      return await readChromeInfinallCookie({
        ...(opts.chromeCookieStores ? { stores: opts.chromeCookieStores } : {}),
        ...(opts.chromeSafeStoragePassword ? { password: opts.chromeSafeStoragePassword } : {}),
        ...(opts.securityRun ? { run: opts.securityRun } : {}),
      })
    } catch (e) {
      lastError = e
      if (!isNoChromeSessionError(e)) throw e
      if (signal?.aborted) throw new Error('登录已取消')
      if (Date.now() >= deadline) throw e
      await sleep(1500)
    }
  }
}

function normalizeAppOriginForOptions(opts) {
  return String(opts.appOrigin || 'https://app.infinall.ai').replace(/\/+$/, '')
}

async function finishLoginResult(result, opts, { signal, fallbackAccountId } = {}) {
  const session = directSession(result, opts)
  if (!session.state.accessToken && session.cookie) await session.refresh({ force: true, signal })
  await session.ensureWorkspace({ signal }).catch(() => '')
  const user = await session.loadUser({ signal })
  return {
    ...result,
    ...(user?.email || fallbackAccountId ? { accountId: user?.email || fallbackAccountId } : {}),
    metadata: {
      ...result.metadata,
      ...(user?.email ? { email: user.email } : {}),
      ...(session.state.workspaceId ? { workspaceId: session.state.workspaceId } : {}),
    },
  }
}

export const InfinallAuthPlugin = async (_input, options) => {
  const opts = options && typeof options === 'object' ? options : {}
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: 'Infinall',
        npm: '@ai-sdk/openai-compatible',
        api: BASE,
        models: {},
      }
    },

    auth: {
      provider: PROVIDER,
      maxConcurrency: 2,
      methods: [
        {
          type: 'oauth',
          label: '登录后粘贴地址/token（最接近 AWS Quick）',
          labels: { zh: '登录后粘贴地址/token（最接近 AWS Quick）', 'zh-TW': '登錄後貼上地址/token（最接近 AWS Quick）', en: 'Paste sign-in address or token' },
          prompts: [
            { type: 'text', key: 'workspaceId', message: 'Workspace ID（可选；留空自动选择默认工作区）', required: false },
          ],
          authorize: async (inputs) => {
            const workspaceId = String(inputs?.workspaceId ?? '').trim()
            const appOrigin = normalizeAppOriginForOptions(opts)
            if (opts.openInfinall !== false) {
              try {
                const { execFile } = await import('node:child_process')
                execFile('open', [`${appOrigin}/?login=true`], () => {})
              } catch {}
            }
            return {
              url: `${appOrigin}/?login=true`,
              opened: true,
              instructions: [
                '已在你的默认浏览器打开 Infinall 登录页；如果打开的不是 Chrome，把链接复制到 Chrome 里登录。',
                '登录后如果地址栏出现带 handoff= 的完整地址，复制整段地址粘贴到下面。',
                '也可以直接粘贴 accessToken / Bearer token；插件会自动识别完整 URL、query string 或纯 token。',
                '注意：Infinall 前端只提供 accessToken handoff，不是可续期 refresh token；它过期后需要重新粘贴。想要免复制自动续期，请改用下面的浏览器登录。',
              ].join('\n'),
              method: 'code',
              callback: async (code, { signal } = {}) => {
                try {
                  const token = parseHandoffInput(code)
                  if (!token) return { type: 'failed', error: '没有识别到 handoff/accessToken。请粘贴地址栏完整地址，或粘贴纯 token。' }
                  const result = authResultForToken(token, workspaceId)
                  result.metadata = { ...result.metadata, login: 'handoff' }
                  return await finishLoginResult(result, opts, { signal })
                } catch (e) {
                  return { type: 'failed', error: `粘贴地址/token 登录失败：${describeVerifyError(e)}` }
                }
              },
            }
          },
        },
        {
          type: 'oauth',
          label: '当前 Chrome 登录态（自动续期）',
          labels: { zh: '当前 Chrome 登录态（自动续期）', 'zh-TW': '目前 Chrome 登錄態（自動續期）', en: 'Use current Chrome sign-in (auto-refresh)' },
          prompts: [
            { type: 'text', key: 'workspaceId', message: 'Workspace ID（可选；留空自动选择默认工作区）', required: false },
          ],
          authorize: async (inputs) => {
            const workspaceId = String(inputs?.workspaceId ?? '').trim()
            return {
              url: INFINALL_LOGIN,
              instructions: '会在你当前 Chrome 打开 Infinall；如果你已经登录，什么都不用做。插件会读取本机 Chrome 的 Infinall 会话 Cookie。macOS 第一次可能要求允许访问 Chrome 数据和 Chrome Safe Storage 钥匙串，点允许/始终允许即可。',
              method: 'auto',
              callback: async (_code, { signal } = {}) => {
                try {
                  if (opts.openInfinall !== false) {
                    const { execFile } = await import('node:child_process')
                    execFile('open', [INFINALL_LOGIN], () => {})
                  }
                  const signed = await readChromeCookieWithWait(opts, { signal, timeoutMs: Number(opts.chromeSignInTimeoutMs) || 5 * 60_000 })
                  const result = authResultForCookie(signed.cookie, workspaceId)
                  result.metadata = { ...result.metadata, login: 'chrome', chromeStore: signed.store }
                  return await finishLoginResult(result, opts, { signal })
                } catch (e) {
                  return { type: 'failed', error: `读取当前 Chrome 登录态失败：${String(e?.message ?? e).slice(0, 420)}` }
                }
              },
            }
          },
        },
        {
          type: 'oauth',
          label: '独立浏览器登录（兜底，不用复制）',
          labels: { zh: '独立浏览器登录（兜底，不用复制）', 'zh-TW': '獨立瀏覽器登錄（兜底，不用複製）', en: 'Separate browser sign-in (fallback, nothing to copy)' },
          prompts: [
            { type: 'text', key: 'workspaceId', message: 'Workspace ID（可选；留空自动选择默认工作区）', required: false },
          ],
          authorize: async (inputs, { signal } = {}) => {
            const workspaceId = String(inputs?.workspaceId ?? '').trim()
            let started
            try {
              started = await browserSignIn({
                timeout: Number(opts.browserSignInTimeoutMs) || 8 * 60_000,
                ...(opts.browserProfile ? { profile: opts.browserProfile, cleanupProfile: false } : {}),
                ...(opts.browserSignInOpen ? { opener: opts.browserSignInOpen } : {}),
              })
            } catch (e) {
              return { type: 'failed', error: `无法打开登录浏览器：${String(e?.message ?? e).slice(0, 300)}` }
            }
            const stop = () => { void started.abort() }
            if (signal) {
              if (signal.aborted) stop()
              else signal.addEventListener('abort', stop, { once: true })
            }
            return {
              url: INFINALL_LOGIN,
              opened: true,
              instructions: '会打开一个独立的 Chrome/Edge 登录窗口。你在里面正常登录 Infinall（Google 一键或邮箱都可以）；登录成功后插件会自动读取会话并关闭窗口，不需要复制 Cookie、验证码或 DevTools。',
              method: 'auto',
              callback: async (_code, { signal: s } = {}) => {
                try {
                  const signed = await started.promise
                  const result = authResultForCookie(signed.cookie, workspaceId)
                  result.metadata = { ...result.metadata, login: 'browser' }
                  return await finishLoginResult(result, opts, { signal: s })
                } catch (e) {
                  return { type: 'failed', error: `浏览器登录失败：${String(e?.message ?? e).slice(0, 300)}` }
                } finally {
                  signal?.removeEventListener?.('abort', stop)
                }
              },
            }
          },
        },
        {
          type: 'oauth',
          label: 'Google 一键登录（手动粘贴）',
          labels: { zh: 'Google 一键登录（手动粘贴）', 'zh-TW': 'Google 一鍵登錄（手動貼上）', en: 'Google sign-in (manual paste)' },
          prompts: [
            { type: 'text', key: 'workspaceId', message: 'Workspace ID（可选；留空自动选择默认工作区）', required: false },
          ],
          authorize: async (inputs) => {
            const workspaceId = String(inputs?.workspaceId ?? '').trim()
            const appOrigin = normalizeAppOriginForOptions(opts)
            return {
              url: `${appOrigin}/?login=true`,
              instructions: [
                '会打开 Infinall 官方登录页。这个方式只适合你已经能拿到 Google credential / idToken 的场景。',
                '把 credential / idToken（或包含 credential 的 JSON）粘贴到下面；插件会用它换取 Infinall 会话。',
                '如果你不知道怎么拿这个串，请改用第一项「登录后粘贴地址/token」，或第二项「当前 Chrome 登录态（自动续期）」。',
              ].join('\n'),
              method: 'code',
              callback: async (code, { signal } = {}) => {
                try {
                  const credential = parseGoogleCredential(code)
                  if (!credential) return { type: 'failed', error: '没有识别到 Google credential / idToken。请粘贴完整返回串，不要粘贴页面地址。' }
                  const f = fetchImplFor(opts)
                  const logged = await loginWithGoogle(f, normalizeOriginForOptions(opts), credential, { signal })
                  const result = resultForGoogleLogin({ token: logged.token, cookie: logged.cookie, workspaceId })
                  return await finishLoginResult(result, opts, { signal })
                } catch (e) {
                  return { type: 'failed', error: describeVerifyError(e) }
                }
              },
            }
          },
        },
        {
          type: 'oauth',
          label: '邮箱验证码登录（备用）',
          labels: { zh: '邮箱验证码登录（备用）', 'zh-TW': '郵箱驗證碼登錄（備用）', en: 'Email code sign-in (fallback)' },
          prompts: [
            { type: 'text', key: 'email', message: 'Infinall 登录邮箱', validate: (v) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v ?? '').trim()) ? undefined : '请输入有效邮箱') },
            { type: 'text', key: 'workspaceId', message: 'Workspace ID（可选；留空自动选择默认工作区）', required: false },
          ],
          authorize: async (inputs, { signal } = {}) => {
            const email = String(inputs?.email ?? '').trim().toLowerCase()
            const workspaceId = String(inputs?.workspaceId ?? '').trim()
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { type: 'failed', error: '请输入有效邮箱' }
            const apiOrigin = normalizeOriginForOptions(opts)
            const f = fetchImplFor(opts)
            try {
              const identified = await identifyEmail(f, apiOrigin, email, { signal })
              return {
                url: '',
                instructions: `验证码已发送到 ${identified.maskedTarget || email}。请把邮箱里的验证码粘贴到下面。`,
                method: 'code',
                callback: async (code, { signal: s } = {}) => {
                  try {
                    const verified = await verifyEmailCode(f, apiOrigin, { sessionId: identified.sessionId, code: String(code ?? '').trim() }, { signal: s })
                    const result = resultForEmailLogin({ email, token: verified.token, cookie: verified.cookie, workspaceId })
                    return await finishLoginResult(result, opts, { signal: s, fallbackAccountId: email })
                  } catch (e) {
                    return { type: 'failed', error: `验证码登录验证失败：${describeVerifyError(e)}` }
                  }
                },
              }
            } catch (e) {
              return { type: 'failed', error: describeVerifyError(e) }
            }
          },
        },
        {
          type: 'oauth',
          label: '粘贴 Infinall Cookie（高级兜底）',
          labels: { zh: '粘贴 Infinall Cookie（高级兜底）', 'zh-TW': '貼上 Infinall Cookie（高級兜底）', en: 'Paste Infinall cookie (advanced fallback)' },
          prompts: [
            { type: 'text', key: 'cookie', message: 'Infinall Cookie 头（至少包含 infinall_session=...）', validate: (v) => (v && v.trim() ? undefined : '必填') },
            { type: 'text', key: 'workspaceId', message: 'Workspace ID（可选；留空自动选择默认工作区）', required: false },
          ],
          authorize: async (inputs) => {
            const cookie = parseCookieInput(inputs?.cookie)
            if (!cookie) return { type: 'failed', error: '请粘贴完整 Cookie 头，至少包含 infinall_session=...' }
            const workspaceId = String(inputs?.workspaceId ?? '').trim()
            const result = authResultForCookie(cookie, workspaceId)
            return {
              url: '',
              instructions: '已读取 Infinall Cookie；插件会在请求前调用 /auth/refresh 获取临时 accessToken。',
              method: 'auto',
              callback: async (_code, { signal } = {}) => {
                try {
                  const session = directSession(result, opts)
                  await session.refresh({ force: true, signal })
                  await session.ensureWorkspace({ signal }).catch(() => '')
                  const user = await session.loadUser({ signal })
                  return {
                    ...result,
                    ...(user?.email ? { accountId: user.email } : {}),
                    metadata: { ...result.metadata, ...(user?.email ? { email: user.email } : {}), ...(session.state.workspaceId ? { workspaceId: session.state.workspaceId } : {}) },
                  }
                } catch (e) {
                  return { type: 'failed', error: `Infinall Cookie 验证失败：${String(e?.message ?? e).slice(0, 300)}` }
                }
              },
            }
          },
        },
        {
          type: 'oauth',
          label: '粘贴 accessToken（临时兜底）',
          labels: { zh: '粘贴 accessToken（临时兜底）', 'zh-TW': '貼上 accessToken（臨時兜底）', en: 'Paste access token (temporary fallback)' },
          prompts: [
            { type: 'text', key: 'token', message: 'Infinall accessToken / Bearer token', validate: (v) => (v && v.trim() ? undefined : '必填') },
            { type: 'text', key: 'workspaceId', message: 'Workspace ID（可选；留空自动选择默认工作区）', required: false },
          ],
          authorize: async (inputs) => {
            const token = String(inputs?.token ?? '').trim().replace(/^bearer\s+/i, '')
            if (!token) return { type: 'failed', error: 'token 必填' }
            const workspaceId = String(inputs?.workspaceId ?? '').trim()
            const result = authResultForToken(token, workspaceId)
            return {
              url: '',
              instructions: '已读取临时 accessToken；它过期后需要重新粘贴。',
              method: 'auto',
              callback: async (_code, { signal } = {}) => {
                try {
                  const session = directSession(result, opts)
                  await session.ensureWorkspace({ signal }).catch(() => '')
                  const user = await session.loadUser({ signal })
                  return {
                    ...result,
                    ...(user?.email ? { accountId: user.email } : {}),
                    metadata: { ...result.metadata, ...(user?.email ? { email: user.email } : {}), ...(session.state.workspaceId ? { workspaceId: session.state.workspaceId } : {}) },
                  }
                } catch (e) {
                  return { type: 'failed', error: `Infinall token 验证失败：${String(e?.message ?? e).slice(0, 300)}` }
                }
              },
            }
          },
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth) return {}
        const session = directSession(auth, opts)
        const apiKey = session.cookie ? 'infinall-cookie' : 'infinall-token'
        return { baseURL: BASE, apiKey, fetch: makeFetch(auth, opts) }
      },
      usage: async (getAuth, _provider, ctx) => {
        const auth = await getAuth()
        if (!auth) return { error: '未登录 Infinall 账号' }
        return infinallUsage(directSession(auth, opts), { signal: ctx?.signal })
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const out = {}
        for (const m of DEFAULT_CHAT_MODELS) {
          out[m.id] = { ...structuredClone(BASE_MODEL), name: m.name }
        }
        if (!auth) return out
        try {
          const session = directSession(auth, opts)
          const live = await listModels(session)
          for (const m of Array.isArray(live) ? live : []) {
            if (!m?.id || out[m.id]) continue
            out[m.id] = { ...structuredClone(BASE_MODEL), name: m.name || m.id }
          }
        } catch {}
        return out
      },
    },
  }
}

export const _internal = { PROVIDER, BASE, DEFAULT_CHAT_MODELS, parseCookieInput }
