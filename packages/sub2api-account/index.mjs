const weekSeconds = 7 * 24 * 60 * 60
const chatSDK = "@ai-sdk/openai-compatible"
const responsesSDK = "@ai-sdk/openai"
const id = "sub2api-account"
const name = "Sub2API 账号订阅"
const expiredMessage = "Sub2API 登录已过期，请重新登录"

function station(value) {
  const url = new URL(value)
  if (url.protocol !== "https:" || url.username || url.password ||
      url.search || url.hash || !["/", "/v1", "/v1/"].includes(url.pathname)) {
    throw new Error("请输入 Sub2API 的 HTTPS 站点地址")
  }
  return url.origin
}

function jwtExpiry(token) {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split(".")[1], "base64url"))
    return Number.isFinite(exp) ? exp * 1000 : 0
  } catch {
    return 0
  }
}

class RequestError extends Error {
  constructor(status) {
    super("Sub2API 请求失败（HTTP " + status + "）")
    this.status = status
  }
}

async function readJSON(fetcher, origin, path, { token, body } = {}) {
  const response = await fetcher(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      accept: "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  })
  if (!response.ok) throw new RequestError(response.status)
  const value = await response.json()
  if (value.code !== undefined && value.code !== 0) {
    throw new Error("Sub2API 未返回成功结果")
  }
  return value.data
}

function tokens(session, now) {
  if (typeof session?.access_token !== "string" || !session.access_token) {
    throw new Error("Sub2API 登录未返回访问令牌")
  }
  const lifetime = Number(session.expires_in)
  const expires = jwtExpiry(session.access_token) || (lifetime > 0 ? now + lifetime * 1000 : 0)
  if (expires <= now) throw new Error("Sub2API 登录令牌已过期或没有有效期")
  const refresh = typeof session.refresh_token === "string" ? session.refresh_token : ""
  return {
    access: session.access_token,
    refresh,
    expires: refresh ? expires : 0,
  }
}

function selectSubscription(data, groupID) {
  if (!Array.isArray(data)) throw new Error("Sub2API 订阅接口返回格式有误")
  const matches = data.filter((row) => row?.status === "active" && Number(row.group_id) === groupID)
  if (matches.length !== 1) throw new Error("该账号下找不到唯一的有效订阅，请核对分组编号")
  return matches[0]
}

function quota(row, now) {
  const windows = []
  for (const [period, label, span] of [
    ["daily", "1 day", 86400],
    ["weekly", "7 days", weekSeconds],
    ["monthly", "30 days", 30 * 86400],
  ]) {
    const limit = Number(row.group?.[period + "_limit_usd"])
    const rawAmount = row[period + "_usage_usd"]
    const amount = Number(rawAmount)
    if (!(Number.isFinite(limit) && limit > 0) || rawAmount == null ||
        !Number.isFinite(amount) || amount < 0) continue
    const start = Date.parse(row[period + "_window_start"])
    const end = start + span * 1000
    const usedAmount = end <= now ? 0 : amount
    windows.push({
      name: label,
      used: usedAmount / limit * 100,
      amount: usedAmount,
      limit,
      unit: "USD",
      span,
      ...(end > now ? { resetsAt: new Date(end).toISOString() } : {}),
    })
  }
  return { plan: row.group?.name || "Sub2API", until: row.expires_at, windows }
}

const originPrompt = { type: "text", key: "origin", message: "Sub2API HTTPS 站点地址" }
const groupPrompt = { type: "text", key: "groupID", message: "API Key 所属的订阅分组编号" }
const keyPrompt = { type: "password", key: "apiKey", message: "模型 API Key" }
const protocolPrompt = {
  type: "select",
  key: "protocol",
  message: "OpenAI 模型协议",
  options: [
    { label: "Responses", value: "responses" },
    { label: "Chat Completions", value: "chat" },
    { label: "Chat Completions + Responses", value: "both" },
  ],
}
const common = [originPrompt, groupPrompt, keyPrompt, protocolPrompt]

export default async function Sub2APIAccount(_input, {
  fetcher = globalThis.fetch,
  now = Date.now,
} = {}) {
  const subscription = async (auth) => selectSubscription(
    await readJSON(fetcher, station(auth.origin), "/api/v1/subscriptions", { token: auth.access }),
    auth.groupID,
  )

  function signIn(label, prompts, getSession) {
    return {
      type: "api",
      label,
      prompts: [...common, ...prompts],
      async authorize(input) {
        try {
          const origin = station(input.origin)
          const groupID = Number(input.groupID)
          const apiKey = input.apiKey?.trim()
          if (!Number.isSafeInteger(groupID) || groupID <= 0 || !apiKey) {
            throw new Error("请填写有效的分组编号和模型 API Key")
          }
          const protocol = ["chat", "responses", "both"].includes(input.protocol) ? input.protocol : "responses"
          const auth = {
            ...tokens(await getSession(origin, input), now()),
            origin,
            groupID,
            apiKey,
            protocol,
          }
          const { user_id: userID } = await subscription(auth)
          if (!Number.isSafeInteger(userID) || userID <= 0) {
            throw new Error("Sub2API 订阅未返回有效的用户编号")
          }
          const models = await readJSON(fetcher, origin, "/v1/models", { token: apiKey })
          if (!Array.isArray(models) || !models.some((m) => typeof m?.id === "string")) {
            throw new Error("模型 API Key 未返回可用模型")
          }
          const accountId = new URL(origin).host + " · " + groupID + " · " + userID
          return { type: "success", ...auth, accountId }
        } catch (error) {
          return { type: "failed", error: error.message }
        }
      },
    }
  }

  const auth = {
    provider: id,
    refreshLead: 60000,
    rotating: true,
    async refresh(current) {
      // Temporary credentials saved by the first version may still have a renewal deadline.
      if (!current?.refresh) return current?.expires > 0 ? { expires: 0 } : undefined
      const origin = station(current.origin)
      try {
        const result = await readJSON(fetcher, origin, "/api/v1/auth/refresh", {
          body: { refresh_token: current.refresh },
        })
        return tokens(result, now())
      } catch (error) {
        if (error.status === 401 || error.status === 403) {
          throw Object.assign(error, { message: expiredMessage, signIn: "expired" })
        }
        throw error
      }
    },
    async usage(getAuth) {
      const current = await getAuth()
      if (!current?.access) return { error: "请登录 Sub2API 账号" }
      const expires = !current.refresh && jwtExpiry(current.access)
      if (expires && expires <= now()) return { error: expiredMessage, signIn: "expired" }
      try {
        return quota(await subscription(current), now())
      } catch (error) {
        return { error: error.message, ...(error.status === 401 ? { signIn: "expired" } : {}) }
      }
    },
    async loader(getAuth) {
      const auth = await getAuth()
      if (!auth?.apiKey) return {}
      return { baseURL: station(auth.origin) + "/v1", apiKey: auth.apiKey }
    },
    methods: [
      signIn("邮箱和密码（建立独立登录）", [
        { type: "text", key: "email", message: "Sub2API 登录邮箱" },
        { type: "password", key: "password", message: "Sub2API 登录密码" },
      ], async (origin, input) => {
        const email = input.email?.trim()
        const password = input.password
        if (!email || !password?.trim()) throw new Error("请填写 Sub2API 登录邮箱和密码")
        const result = await readJSON(fetcher, origin, "/api/v1/auth/login", {
          body: { email, password },
        })
        if (result?.requires_2fa) throw new Error("该站点需要二步验证，请导入独立登录的令牌")
        if (!result?.refresh_token) throw new Error("该站点未签发刷新令牌")
        return result
      }),
      signIn("导入访问令牌（临时查额度）", [
        { type: "password", key: "access", message: "Sub2API Bearer 登录令牌" },
      ], async (_origin, input) => {
        const access = input.access?.trim().replace(/^Bearer(?:\s+|$)/i, "")
        if (!access) throw new Error("请填写 Sub2API Bearer 登录令牌")
        return { access_token: access }
      }),
    ],
  }

  return {
    async config(config) {
      config.provider ??= {}
      config.provider[id] = {
        name,
        npm: chatSDK,
        ...config.provider[id],
      }
    },
    auth,
    provider: {
      id,
      name,
      async models(provider, { auth } = {}) {
        if (!auth?.apiKey) return provider?.models ?? {}
        const origin = station(auth.origin)
        const list = await readJSON(fetcher, origin, "/v1/models", { token: auth.apiKey })
        if (!Array.isArray(list)) return provider?.models ?? {}
        const npm = auth.protocol === "responses" ? responsesSDK : chatSDK
        return Object.fromEntries(list.filter((m) => typeof m?.id === "string" && m.id).map((m) => [
          m.id, {
            ...provider?.models?.[m.id],
            id: m.id,
            name: m.name || m.id,
            api: { id: m.id, url: origin + "/v1", npm },
            ...(auth.protocol === "both" ? { also: [responsesSDK] } : {}),
          },
        ]))
      },
    },
  }
}
