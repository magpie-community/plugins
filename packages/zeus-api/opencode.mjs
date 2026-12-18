import { accountButtons, addOfficial } from "./official.mjs"

const id = "zeus-api"
const name = "Zeus-API 宙斯"
const origin = "https://zeusnorun.com"
const baseURL = origin + "/v1"
const messages = "@ai-sdk/anthropic"
const responses = "@ai-sdk/openai"
const chat = "@ai-sdk/openai-compatible"
const paths = new Set(["/v1/messages", "/v1/messages/count_tokens", "/v1/responses", "/v1/responses/compact", "/v1/chat/completions"])

function apiKey(auth) {
  if (auth?.type !== "api" || typeof auth.key !== "string") return ""
  const key = auth.key.trim().replace(/^Bearer\s+/i, "")
  return /^[!-~]+$/.test(key) ? key : ""
}

function expired() {
  return Object.assign(new Error("Zeus API Key 无效或已过期，请重新登录。"), { signIn: "expired" })
}

async function readZeus(path, key) {
  let response
  try {
    response = await fetch(baseURL + path, {
      headers: { authorization: "Bearer " + key, accept: "application/json" },
      signal: AbortSignal.timeout(12000),
      redirect: "error",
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

function zeusFetch(key) {
  return async (input, init = {}) => {
    const request = input instanceof Request ? input : null
    const url = new URL(request?.url ?? input)
    if (url.origin !== origin || url.username || url.password || !paths.has(url.pathname)) {
      throw new Error("Zeus 仅允许向 zeusnorun.com 的模型接口发出请求。")
    }
    const headers = new Headers(init.headers ?? request?.headers)
    for (const header of ["authorization", "x-api-key", "x-goog-api-key", "cookie", "proxy-authorization", "host"]) {
      headers.delete(header)
    }
    if (url.pathname.startsWith("/v1/messages")) headers.set("x-api-key", key)
    else headers.set("authorization", "Bearer " + key)
    return fetch(input, { ...init, headers, redirect: "error" })
  }
}

export async function ZeusAuthPlugin({ magpie } = {}) {
  const canAdd = magpie?.cardActions === true
  return {
    async config(config) {
      config.provider ??= {}
      config.provider[id] ??= { name, npm: chat, api: baseURL, passthrough: true, models: {} }
    },
    auth: {
      provider: id,
      methods: [{
        type: "api",
        label: "Zeus API Key",
        prompts: [{ type: "password", key: "apiKey", message: "Zeus API Key", placeholder: "sk-…" }],
        async authorize(inputs) {
          const key = apiKey({ type: "api", key: inputs?.apiKey })
          if (!key) return { type: "failed", error: "请填写有效的 Zeus API Key。" }
          try {
            const result = await readZeus("/models", key)
            if (!Object.keys(modelList(result?.data, {})).length) {
              return { type: "failed", error: "该密钥没有可用的对话模型，请检查 Zeus 分组。" }
            }
            return { type: "success", key }
          } catch (error) {
            return { type: "failed", error: error.message }
          }
        },
      }],
      async loader(getAuth) {
        const key = apiKey(await getAuth())
        if (!key) return {}
        return { baseURL, apiKey: key, fetch: zeusFetch(key) }
      },
      async usage(getAuth) {
        const key = apiKey(await getAuth())
        if (!key) return { windows: [], error: "请先填写 Zeus API Key。" }
        try {
          const card = usageCard(await readZeus("/usage", key))
          if (canAdd) card.actions = accountButtons()
          return card
        } catch (error) {
          return { windows: [], error: error.message, ...(error.signIn ? { signIn: error.signIn } : {}) }
        }
      },
      // Only a confirmed card action may initiate an official sign-in.
      // Neither the Zeus account nor a vendor credential enters this path.
      ...(canAdd ? { action: (_getAuth, _provider, action) => addOfficial(action) } : {}),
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
