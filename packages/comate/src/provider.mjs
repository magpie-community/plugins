import { DEFAULT_HOST, createClient, redact, trimHost } from "./comate-client.mjs"
import {
  buildCookieHeader,
  createDeviceLogin,
  extractLicenseFromAuth,
  licensePageUrl,
  missingCookies,
  parseCookieString,
  readLocalComateLicense,
  verifyAndBuildLicenseAuth,
  verifyCookies,
} from "./comate-auth.mjs"
import { createUsageReader } from "./comate-usage.mjs"
import { toMagpieModel } from "./models.mjs"
import { createSessionStore, SESSION_DEFAULTS } from "./sessions.mjs"
import { handleChatCompletions } from "./handler.mjs"

export const DEFAULT_PROVIDER_ID = "comate"
export const PROVIDER_NAME = "文心快码 Comate"
export const VIRTUAL_BASE_URL = "https://comate.baidu.com/baidu-comate-bridge/v1"

export const PLUGIN_ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTYiIGZpbGw9IiMyNDY4RjIiLz48cGF0aCBkPSJNNDIgMjJhMTQgMTQgMCAxIDAgMCAyMCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZmZmIiBzdHJva2Utd2lkdGg9IjciIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjxjaXJjbGUgY3g9IjQyIiBjeT0iMzIiIHI9IjQiIGZpbGw9IiM2N0U4RjkiLz48L3N2Zz4="

const MODEL_CACHE_TTL_MS = 10 * 60 * 1000

export const OPTION_KEYS = Object.freeze({
  SESSION_REUSE: "session_reuse",
  MCP_TOOL_MODE: "mcp_tool_mode",
})

function requestUrl(input) {
  try {
    return input instanceof Request ? new URL(input.url) : new URL(String(input))
  } catch {
    return null
  }
}

function headerOf(input, init, name) {
  try {
    const fromInit = init?.headers ? new Headers(init.headers).get(name) : null
    return fromInit ?? (input instanceof Request ? input.headers.get(name) : null) ?? undefined
  } catch {
    return undefined
  }
}

async function readJsonBody(input, init) {
  let raw = init?.body
  if (raw == null && input instanceof Request) raw = await input.text()
  if (raw instanceof Uint8Array || raw instanceof ArrayBuffer) raw = new TextDecoder().decode(raw)
  if (typeof raw !== "string") raw = raw == null ? "" : String(raw)
  return JSON.parse(raw || "{}")
}

function jsonError(status, message, type = "api_error") {
  return new Response(JSON.stringify({ error: { message, type, code: status } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

export function createComateProviderHooks(input = {}, options = {}) {
  const providerId = String(options.providerId || DEFAULT_PROVIDER_ID)
  const host = trimHost(options.host || DEFAULT_HOST)
  const dataDir = input?.directory || options.dataDir || undefined
  const fetchImpl = options.fetchImpl
  const modelCache = new Map()
  const sessions = createSessionStore({
    ttlMs: Number(options.sessionTtlMs) || SESSION_DEFAULTS.ttlMs,
    max: Number(options.sessionMax) || SESSION_DEFAULTS.max,
  })

  // Dynamically read Magpie UI options per request (never cached at plugin init).
  const isSessionReuseEnabled = () => {
    const uiVal = input?.magpie?.option?.(providerId, OPTION_KEYS.SESSION_REUSE)
    if (typeof uiVal === "boolean") return uiVal
    if (typeof options.sessionReuse === "boolean") return options.sessionReuse
    return true
  }

  const resolveToolMode = () => {
    const uiVal = input?.magpie?.option?.(providerId, OPTION_KEYS.MCP_TOOL_MODE)
    if (typeof uiVal === "boolean") return uiVal ? "mcp" : "xml"
    return options.toolMode === "mcp" ? "mcp" : "xml"
  }

  const resolveLicense = async (auth, signal) => {
    const direct = extractLicenseFromAuth(auth)
    if (direct) return direct
    if (Array.isArray(auth?.cookies) && auth.cookies.length) {
      const info = await verifyCookies(auth.cookies, { host, fetchImpl, signal })
      if (info.license) return info.license
    }
    return ""
  }

  const listRawModels = async (license, signal) => {
    const hit = modelCache.get(license)
    if (hit && Date.now() - hit.at < MODEL_CACHE_TTL_MS) return hit.list
    const client = createClient({ license, options: { ...options, host }, fetchImpl })
    const list = await client.listModels(signal)
    modelCache.set(license, { at: Date.now(), list })
    return list
  }

  const usageReader = createUsageReader({ host, dataDir, fetchImpl })

  return {
    async config(cfg) {
      cfg.provider ??= {}
      const existing = cfg.provider[providerId] ?? {}
      cfg.provider[providerId] = {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        ...existing,
        models: {
          ...(existing.models ?? {}),
        },
      }
    },

    provider: {
      id: providerId,
      async models(providerOrGetAuth, ctx = {}) {
        const fallback =
          providerOrGetAuth && typeof providerOrGetAuth === "object" && providerOrGetAuth.models
            ? providerOrGetAuth.models
            : {}
        let auth
        try {
          if (typeof providerOrGetAuth === "function") {
            auth = await providerOrGetAuth()
          } else if (typeof ctx?.getAuth === "function") {
            auth = await ctx.getAuth()
          } else if (typeof ctx?.auth === "function") {
            auth = await ctx.auth()
          } else if (ctx?.auth && typeof ctx.auth === "object") {
            auth = ctx.auth
          }
        } catch {
          return fallback
        }
        if (!auth) return fallback

        const license = await resolveLicense(auth, ctx?.signal).catch(() => "")
        if (!license) return fallback

        let rawList
        try {
          const client = createClient({ license, options: { ...options, host }, fetchImpl })
          rawList = await client.listModels(ctx?.signal)
          modelCache.set(license, { at: Date.now(), list: rawList })
        } catch (err) {
          if (err?.kind === "auth" || err?.status === 401) {
            throw Object.assign(new Error(redact(err?.message || "Comate 拒绝了 License", license)), {
              signIn: "expired",
            })
          }
          return fallback
        }
        if (!rawList.length) return fallback

        const entries = {}
        for (const raw of rawList) {
          const mapped = toMagpieModel(raw, { baseUrl: VIRTUAL_BASE_URL })
          if (mapped) entries[mapped.id] = mapped
        }
        return entries
      },
    },

    "chat.headers": async (hookInput, output) => {
      const pid =
        hookInput?.model?.providerID ||
        hookInput?.model?.provider?.id ||
        hookInput?.providerID ||
        ""
      if (pid && pid !== providerId) return
      const sid = hookInput?.sessionID || hookInput?.sessionId || ""
      if (!sid) return
      output.headers ??= {}
      output.headers["x-magpie-session"] = String(sid)
    },

    auth: {
      provider: providerId,
      icon: PLUGIN_ICON,

      options: [
        {
          key: OPTION_KEYS.SESSION_REUSE,
          type: "boolean",
          label: "多轮会话复用（省额度）",
          description: "同一对话后续轮次复用 Comate 会话，仅发送新增消息与工具结果。",
          default: true,
        },
        {
          key: OPTION_KEYS.MCP_TOOL_MODE,
          type: "boolean",
          label: "实验性 MCP 工具桥接",
          description: "开启后将客户端工具暴露为虚拟 MCP 服务器（默认关闭，使用 XML 桥接）。",
          default: false,
        },
      ],

      loader: (getAuth) => ({
        baseURL: VIRTUAL_BASE_URL,
        apiKey: "baidu-comate-bridge",
        fetch: async (reqInput, init) => {
          const url = requestUrl(reqInput)
          const path = url?.pathname ?? ""
          const method = (init?.method ?? (reqInput instanceof Request ? reqInput.method : "GET")).toUpperCase()

          let auth
          try {
            auth = await getAuth()
          } catch (err) {
            return jsonError(401, String(err?.message || "请先登录文心快码 Comate"), "authentication_error")
          }

          let license
          try {
            license = await resolveLicense(auth, init?.signal)
          } catch (err) {
            return jsonError(401, redact(err?.message || "无法获取有效 Comate License"), "authentication_error")
          }
          if (!license) {
            return jsonError(401, "未找到有效的 Comate License，请重新登录", "authentication_error")
          }

          if (/\/models\/?$/.test(path) && method === "GET") {
            const list = await listRawModels(license, init?.signal).catch(() => [])
            const data = list.map((m) => ({
              id: m.modelId ?? m.id,
              object: "model",
              owned_by: "baidu-comate",
              name: m.displayName || m.modelId || m.id,
            }))
            return new Response(JSON.stringify({ object: "list", data }), {
              status: 200,
              headers: { "content-type": "application/json; charset=utf-8" },
            })
          }

          if (!/\/chat\/completions\/?$/.test(path)) {
            return jsonError(404, `baidu-comate-bridge 仅支持 /chat/completions 与 /models（收到 ${path}）`, "invalid_request_error")
          }

          let body
          try {
            body = await readJsonBody(reqInput, init)
          } catch {
            return jsonError(400, "请求体必须是合法 JSON", "invalid_request_error")
          }

          return handleChatCompletions({
            body,
            license,
            options: {
              ...options,
              host,
              toolMode: resolveToolMode(),
            },
            signal: init?.signal,
            sessions: isSessionReuseEnabled() ? sessions : undefined,
            effortHeader: headerOf(reqInput, init, "x-magpie-effort"),
            getModelInfo: async (modelId) => {
              const list = await listRawModels(license, init?.signal).catch(() => [])
              return list.find((m) => (m.modelId ?? m.id) === modelId)
            },
            fetchImpl,
          })
        },
      }),

      async usage(getAuth) {
        return usageReader(getAuth)
      },

      methods: [
        {
          type: "oauth",
          label: "文心快码官网一键设备授权（推荐，免抓包）",
          authorize: async () => createDeviceLogin({ host, fetchImpl }),
        },
        {
          type: "oauth",
          label: "自动读取本机 Comate 客户端 License",
          authorize: async () => ({
            url: "",
            instructions:
              "只读检测本机 Comate 客户端或 VS Code Comate 插件设置里的 baidu.comate.license / Comate.license，不修改原文件。",
            method: "auto",
            async callback() {
              const localLic = readLocalComateLicense()
              if (localLic?.license) {
                const res = await verifyAndBuildLicenseAuth(localLic.license, { host, fetchImpl })
                if (res.type === "success") {
                  return { ...res, source: "local" }
                }
              }
              return {
                type: "failed",
                error: "本机未找到可用的 Comate License，请改用「官网一键设备授权」或「手动粘贴 License」登录。",
              }
            },
          }),
        },
        {
          type: "oauth",
          label: "手动粘贴 Comate License",
          authorize: async () => ({
            url: licensePageUrl(host),
            instructions:
              "1. 打开上方文心快码个人中心并登录百度账号。\n" +
              "2. 复制个人中心里的 License UUID，粘贴到下方输入框。",
            method: "code",
            async callback(code) {
              return verifyAndBuildLicenseAuth(code, { host, fetchImpl })
            },
          }),
        },
        {
          type: "oauth",
          label: "粘贴百度网页 Cookie（同时解锁积分卡片）",
          authorize: async () => ({
            url: licensePageUrl(host),
            instructions:
              "1. 登录 comate.baidu.com 个人中心，按 F12 → Network，刷新页面后点击任意 comate.baidu.com 请求。\n" +
              "2. 复制 Request Headers 中的完整 Cookie 值（必须含 BDUSS，注意 document.cookie 拿不到 httpOnly 的 BDUSS）并粘贴到下方。",
            method: "code",
            async callback(rawCookie) {
              const cookies = parseCookieString(rawCookie)
              if (!cookies.length) {
                return { type: "failed", error: "请粘贴完整的 Cookie 字符串（name=value; ...）" }
              }
              const missing = missingCookies(cookies)
              if (missing.length) {
                return {
                  type: "failed",
                  error: `Cookie 缺少关键字段：${missing.join(", ")}。请确认是从 Network 请求头复制的完整 Cookie。`,
                }
              }
              try {
                const info = await verifyCookies(cookies, { host, fetchImpl })
                if (!info.license) {
                  return {
                    type: "failed",
                    error: "Cookie 验证通过但未获取到 Comate License，请先在 comate.baidu.com 个人中心开通文心快码。",
                  }
                }
                return {
                  type: "success",
                  access: info.license,
                  refresh: "",
                  expires: 0,
                  key: info.license,
                  license: info.license,
                  cookies,
                  source: "cookie",
                  accountId: String(info.displayName || info.username || "Comate"),
                  name: String(info.displayName || info.username || ""),
                }
              } catch (err) {
                return { type: "failed", error: err?.message || "Cookie 验证失败，请重新登录复制" }
              }
            },
          }),
        },
      ],
    },
  }
}
