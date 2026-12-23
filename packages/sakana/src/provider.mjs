import { createHash } from "node:crypto"
import { extractSakanaCookie, getUserInfo, manualSignIn } from "./auth.mjs"
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODELS,
  OPTION_KEYS,
  PROVIDER_ID,
  PROVIDER_NAME,
  buildConfigModels,
  buildRuntimeModel,
} from "./constants.mjs"
import { createSakanaFetch } from "./sakana-client.mjs"

const NPM = "@ai-sdk/openai-compatible"
const USAGE_CACHE_TTL_MS = 30_000
const USAGE_CACHE_LIMIT = 64

function cookieFromAuth(auth) {
  if (!auth || typeof auth !== "object") return ""
  if (auth.type === "oauth" && typeof auth.access === "string") {
    return extractSakanaCookie(auth.access)
  }
  if (auth.type === "api" && typeof auth.key === "string") {
    return extractSakanaCookie(auth.key)
  }
  return ""
}

function readBoolOption(input, key, fallback) {
  const fn = input?.magpie?.option
  if (typeof fn !== "function") return fallback
  const value = fn(PROVIDER_ID, key)
  if (typeof value === "boolean") return value
  return fallback
}

export function createSakanaProviderHooks(input = {}, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const resolveBaseUrl = () =>
    String(options.baseUrl || process.env.SAKANA_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "")

  // In-memory only, keyed by SHA-256 of the cookie so accounts stay strictly isolated
  const userCache = new Map()

  function cacheKeyFor(cookie) {
    return createHash("sha256").update(cookie).digest("hex")
  }

  async function fetchCachedUser(cookie) {
    const key = cacheKeyFor(cookie)
    const now = Date.now()
    for (const [id, entry] of userCache) {
      if (now - entry.at >= USAGE_CACHE_TTL_MS) userCache.delete(id)
    }
    const hit = userCache.get(key)
    if (hit) return { user: hit.user, fresh: false }
    const user = await getUserInfo(cookie, { fetchImpl, baseUrl: resolveBaseUrl() })
    userCache.delete(key)
    if (userCache.size >= USAGE_CACHE_LIMIT) userCache.delete(userCache.keys().next().value)
    userCache.set(key, { user, at: Date.now() })
    return { user, fresh: true }
  }

  return {
    config: async (config) => {
      config.provider ??= {}
      const existing = config.provider[PROVIDER_ID] ?? {}
      config.provider[PROVIDER_ID] = {
        name: PROVIDER_NAME,
        npm: NPM,
        api: `${resolveBaseUrl()}/v1`,
        ...existing,
        models: { ...buildConfigModels(), ...(existing.models ?? {}) },
      }
    },

    provider: {
      id: PROVIDER_ID,
      async models(providerOrGetAuth) {
        const provider =
          providerOrGetAuth && typeof providerOrGetAuth === "object" ? providerOrGetAuth : { api: `${resolveBaseUrl()}/v1` }
        return Object.fromEntries(DEFAULT_MODELS.map((m) => [m.id, buildRuntimeModel(provider, m, PROVIDER_ID)]))
      },
    },

    auth: {
      provider: PROVIDER_ID,

      options: [
        {
          key: OPTION_KEYS.TOOL_BRIDGE,
          type: "boolean",
          default: true,
          label: "Tool-calling bridge (<tool_call>)",
          labels: { zh: "启用工具调用桥接（<tool_call>）" },
          description: "Translate OpenAI tools into <tool_call> prompts and parse streamed tool calls back to OpenAI format.",
          descriptions: { zh: "将 OpenAI tools 转换为 <tool_call> 提示词并流式解析回标准 tool_calls，适配 Agent / IDE 客户端。" },
        },
        {
          key: OPTION_KEYS.WEB_SEARCH,
          type: "boolean",
          default: false,
          label: "Sakana web search",
          labels: { zh: "启用 Sakana 原生联网搜索" },
          description: "Pass webSearchEnabled=true to chat.sakana.ai.",
          descriptions: { zh: "向 chat.sakana.ai 传入 webSearchEnabled=true 开启联网检索。" },
        },
        {
          key: OPTION_KEYS.AUTO_CLEANUP,
          type: "boolean",
          default: true,
          label: "Auto-delete temporary chats",
          labels: { zh: "请求结束后自动清理临时会话" },
          description: "Best-effort delete temporary Sakana conversations after each completion.",
          descriptions: { zh: "每次对话完成后尝试删除在 chat.sakana.ai 创建的临时会话，保持网页历史整洁。" },
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth()
        const cookie = cookieFromAuth(auth)
        if (!cookie) return {}

        return {
          baseURL: `${resolveBaseUrl()}/v1`,
          apiKey: "sakana-bridge",
          fetch: createSakanaFetch({
            fetchImpl,
            resolveCookie: async () => cookieFromAuth(await getAuth()),
            resolveBaseUrl,
            getToolBridge: () => readBoolOption(input, OPTION_KEYS.TOOL_BRIDGE, true),
            getWebSearch: () => readBoolOption(input, OPTION_KEYS.WEB_SEARCH, false),
            getAutoCleanup: () => readBoolOption(input, OPTION_KEYS.AUTO_CLEANUP, true),
          }),
        }
      },

      async usage(getAuth) {
        const auth = await getAuth()
        const cookie = cookieFromAuth(auth)
        if (!cookie) {
          return { error: "not signed in", signIn: "kept" }
        }
        try {
          const { user, fresh } = await fetchCachedUser(cookie)
          if (user.isAnonymous) {
            return {
              error: "Anonymous Sakana session — sign in on chat.sakana.ai and paste a logged-in cookie.",
              signIn: "expired",
            }
          }
          return {
            user: user.email || user.username || auth.accountId || user.id || "Sakana User",
            plan: "Sakana Chat (Fugu Max / Namazu)",
            // /api/user answered just now for the cookie requests send, as a
            // signed-in user (a 401/403 or an anonymous session says
            // "expired"), so the sign-in works: "renewed" takes off a lapse
            // magpie marked before (a request's 401), as agy-cli
            // (plugins#2309) and agy-tui (0.1.96) do. "kept" left the account
            // signed out in magpie while it read fine. A user read before
            // (the 30-second cache) is a reading from earlier: "kept".
            signIn: fresh ? "renewed" : "kept",
          }
        } catch (err) {
          return {
            error: err?.message ?? String(err),
            signIn: err?.signIn === "expired" || err?.status === 401 ? "expired" : "kept",
          }
        }
      },

      methods: [
        {
          type: "oauth",
          label: "粘贴 Sakana Cookie 登录（sakana-chat）",
          authorize: async () => manualSignIn({ fetchImpl, baseUrl: resolveBaseUrl() }),
        },
      ],
    },
  }
}
