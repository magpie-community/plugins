const id = "zeus-api"
const name = "Zeus-API 宙斯"
const origin = "https://zeusnorun.com"
const baseURL = origin + "/v1"
const messages = "@ai-sdk/anthropic"
const responses = "@ai-sdk/openai"
const chat = "@ai-sdk/openai-compatible"
const paths = new Set(["/v1/messages", "/v1/messages/count_tokens", "/v1/responses", "/v1/responses/compact", "/v1/chat/completions"])

// Generic sk- keys have no reliable issuer marker. Catch recognizable
// mispastes before validation and clearly label the destination in the prompt.
const foreignCredential = /^(?:sk-(?:ant|proj|svcacct|admin)-|xai-|gh[pousr]_|github_pat_|AIza|ya29\.|1\/\/|eyJ[\w-]+\.[\w-]+\.|https?:\/\/)/i

function apiKey(auth) {
  if (auth?.type !== "api" || typeof auth.key !== "string") return ""
  const key = auth.key.trim().replace(/^Bearer\s+/i, "")
  return /^[!-~]+$/.test(key) && !foreignCredential.test(key) ? key : ""
}

function expired() {
  return Object.assign(new Error("Zeus API Key 无效或已过期，请重新登录。"), { signIn: "expired" })
}

async function readZeus(path, key, signal) {
  let response
  try {
    const timeout = AbortSignal.timeout(12000)
    response = await fetch(baseURL + path, {
      headers: { authorization: "Bearer " + key, accept: "application/json" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error", credentials: "omit",
    })
  } catch {
    throw new Error("未能连接 Zeus，请检查网络后重试。")
  }
  if (response.status === 401) throw expired()
  if (response.status === 403) throw new Error("Zeus 拒绝访问，请检查密钥分组和访问限制（HTTP 403）。")
  if (response.status === 429) throw new Error("Zeus 请求过于频繁，请稍后重试（HTTP 429）。")
  if (!response.ok) throw new Error("Zeus 请求失败（HTTP " + response.status + "）。")
  try {
    return await response.json()
  } catch {
    throw new Error("Zeus 返回的数据格式异常，请稍后重试。")
  }
}

function modelList(data, configured) {
  if (!Array.isArray(data)) throw new Error("Zeus 没有返回有效的模型列表，请重试。")
  const entries = []
  for (const row of data) {
    const model = row?.id
    if (typeof model !== "string" || !/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(model)) continue
    const family = model.split("/").pop()
    if (/embedding|rerank|dall-e|whisper|audio|tts|realtime|moderation|image-|transcribe|^sora-/i.test(family)) continue
    const claude = /^claude-/i.test(family)
    const gpt = /^(gpt-(?:[5-9]|[1-9]\d)|o[1-9]|codex)/i.test(family)
    const npm = claude ? messages : gpt ? responses : chat
    const label = [row.display_name, row.name].find(value => typeof value === "string" && value.trim())
    const existing = Object.hasOwn(configured, model) ? configured[model] : undefined
    if (existing?.disabled) continue
    entries.push([model, {
      id: model,
      name: label?.trim() || model,
      capabilities: {
        toolcall: true,
        reasoning: gpt || (claude && !/haiku/i.test(family)),
        attachment: gpt || claude,
        input: { text: true, image: gpt || claude },
        output: { text: true },
      },
      ...existing,
      api: { id: model, url: baseURL, npm },
    }])
  }
  if (data.length && !entries.length && !data.some(row => typeof row?.id === "string" && row.id.trim())) {
    throw new Error("Zeus 模型列表缺少模型 ID，请重试。")
  }
  return Object.fromEntries(entries)
}

function number(value) {
  if (typeof value === "string" && value.trim()) value = Number(value)
  return Number.isFinite(value) ? value : undefined
}

function dollars(value) {
  return "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false })
}

function usageCard(data) {
  if (data?.isValid === false) throw expired()
  const unit = data?.unit || "USD"
  const remaining = number(data?.remaining) ?? number(data?.balance)
  const windows = []
  const card = { plan: data?.planName || "Zeus-API", windows }
  if (remaining !== undefined) {
    const balanceText = unit === "USD" ? dollars(remaining) : remaining + " " + unit
    card.balance = balanceText
    windows.push({ name: "余额", balance: remaining, unit, balanceText })
  }
  const today = data?.usage?.today
  const requests = number(today?.requests)
  const cost = number(today?.actual_cost)
  const details = []
  if (requests !== undefined) details.push(requests + " 次请求")
  if (cost !== undefined) details.push(dollars(cost))
  if (details.length) windows.push({ name: "今日", display: details.join(" · "), aside: true })
  if (!windows.length) throw new Error("Zeus 未提供此密钥的额度信息，请在控制台查看。")
  return card
}

// Magpie passthrough supplies the original client headers. Rebuild only the
// protocol fields so cookies, identity headers and SDK options stay local.
function modelHeaders(source, key, claude) {
  const incoming = new Headers(source)
  const headers = new Headers({ "content-type": "application/json" })
  const accept = incoming.get("accept")
  if (accept === "text/event-stream" || accept === "application/json") headers.set("accept", accept)
  if (claude) {
    const version = incoming.get("anthropic-version")
    const beta = incoming.get("anthropic-beta")
    headers.set("anthropic-version", /^\d{4}-\d\d-\d\d$/.test(version) ? version : "2023-06-01")
    if (beta && beta.length <= 2048 && beta.split(",").every(flag => /^[a-z0-9-]+-\d{4}-\d\d-\d\d$/.test(flag.trim()))) {
      headers.set("anthropic-beta", beta)
    }
    headers.set("x-api-key", key)
  } else {
    headers.set("authorization", "Bearer " + key)
  }
  return headers
}

function zeusFetch(key) {
  return async (input, init = {}) => {
    const request = input instanceof Request ? input : null
    let target, headers, body, signal
    try {
      const url = new URL(request?.url ?? input)
      const claude = url.pathname.startsWith("/v1/messages")
      const method = init.method ?? request?.method ?? "POST"
      if (url.origin !== origin || url.username || url.password || url.hash || !paths.has(url.pathname)
        || (url.search && !(claude && /^\?beta=(true|false)$/.test(url.search))) || method.toUpperCase() !== "POST") {
        throw new Error()
      }
      target = origin + url.pathname + url.search
      headers = modelHeaders(init.headers ?? request?.headers, key, claude)
      body = init.body ?? request?.body
      signal = init.signal ?? request?.signal
    } catch {
      throw new Error("Zeus 仅允许向 zeusnorun.com 的模型接口发送有效的 POST 请求。")
    }
    try {
      return await fetch(target, {
        method: "POST", headers, body, signal, redirect: "error", credentials: "omit",
        ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
      })
    } catch {
      if (signal?.aborted) throw new DOMException("已取消 Zeus 请求。", "AbortError")
      throw new Error("未能连接 Zeus，请检查网络后重试。")
    }
  }
}

export async function ZeusAuthPlugin() {
  return {
    async config(config) {
      config.provider ??= {}
      config.provider[id] ??= { name, npm: chat, api: baseURL, passthrough: true, models: {} }
    },
    auth: {
      provider: id,
      methods: [{
        type: "api",
        label: "宙斯中转密钥 · Zeus API Key",
        prompts: [{ type: "password", key: "apiKey", message: "仅限 zeusnorun.com 签发的宙斯密钥，请勿填写官方密码、授权码或官方 API Key。", placeholder: "宙斯 API Key" }],
        async authorize(inputs, { signal } = {}) {
          const cancelled = { type: "failed", error: "已取消宙斯登录。" }
          if (signal?.aborted) return cancelled
          const key = apiKey({ type: "api", key: inputs?.apiKey })
          if (!key) return { type: "failed", error: "请仅填写 zeusnorun.com 签发的宙斯密钥。官方账号请从「供应商 → ＋ 添加供应商」添加。" }
          try {
            const result = await readZeus("/models", key, signal)
            if (signal?.aborted) return cancelled
            if (!Object.keys(modelList(result?.data, {})).length) {
              return { type: "failed", error: "该密钥没有可用的对话模型，请检查 Zeus 分组。" }
            }
            return { type: "success", key }
          } catch (error) {
            if (signal?.aborted) return cancelled
            return { type: "failed", error: error.message }
          }
        },
      }],
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth) return {}
        const key = apiKey(auth)
        if (!key) throw expired()
        return { baseURL, apiKey: key, fetch: zeusFetch(key) }
      },
      async usage(getAuth) {
        const key = apiKey(await getAuth())
        if (!key) return { windows: [], error: "请先填写 Zeus API Key。" }
        try {
          return usageCard(await readZeus("/usage", key))
        } catch (error) {
          return { windows: [], error: error.message, ...(error.signIn ? { signIn: error.signIn } : {}) }
        }
      },
    },
    provider: {
      id,
      name,
      async models(provider, { auth } = {}) {
        if (!auth) return provider.models ?? {}
        const key = apiKey(auth)
        if (!key) throw expired()
        const result = await readZeus("/models", key)
        return modelList(result?.data, provider.models ?? {})
      },
    },
  }
}
