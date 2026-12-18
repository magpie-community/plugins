import { createHash } from "node:crypto"

const PROVIDER = "monoize"
const CHAT = "@ai-sdk/openai-compatible"
const RESPONSES = "@ai-sdk/openai"
const MESSAGES = "@ai-sdk/anthropic"
const PROTOCOLS = [CHAT, RESPONSES, MESSAGES]
const TIMEOUT_MS = 15_000

function baseURL(value) {
  let url
  try {
    url = new URL(String(value ?? "").trim())
  } catch {
    throw new Error("Enter a Monoize address, such as https://monoize.example.com")
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Use an HTTP or HTTPS address without credentials, a query, or a fragment")
  }
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/(?:api\/)?v1(?:beta)?$/, "")
  return url.toString().replace(/\/$/, "")
}

function accountOf(auth) {
  if (auth?.type !== "api" || typeof auth.key !== "string" || !auth.key) {
    throw new Error("Sign in to Monoize with an API key")
  }
  return { base: baseURL(auth.metadata?.baseURL), key: auth.key }
}

function accountName(base, key) {
  const url = new URL(base)
  const identity = createHash("sha256").update(base).update("\0").update(key).digest("hex").slice(0, 8)
  return `${url.host}${url.pathname === "/" ? "" : url.pathname} · ${identity}`
}

async function readJSON(base, path, key, signal) {
  const deadline = AbortSignal.timeout(TIMEOUT_MS)
  const response = await fetch(`${base}${path}`, {
    headers: { accept: "application/json", authorization: `Bearer ${key}` },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  })
  if (!response.ok) {
    const error = new Error(`Monoize ${path} returned HTTP ${response.status}`)
    if (response.status === 401) error.signIn = "expired"
    throw error
  }
  try {
    return await response.json()
  } catch {
    throw new Error(`Monoize ${path} did not return JSON`)
  }
}

async function listModels(base, key, signal) {
  const reply = await readJSON(base, "/v1/models", key, signal)
  if (!Array.isArray(reply?.data) || reply.data.some((model) => typeof model?.id !== "string" || !model.id)) {
    throw new Error("Monoize /v1/models returned an invalid model list")
  }
  return reply.data
}

async function modelLimits(base, key, signal) {
  const reply = await readJSON(base, "/v1beta/models", key, signal)
  if (!Array.isArray(reply?.models)) return new Map()
  return new Map(reply.models.filter((model) => typeof model?.name === "string" && model.name.startsWith("models/"))
    .map((model) => [model.name.slice("models/".length), model]))
}

function protocolFor(id) {
  const name = id.split("/").at(-1).toLowerCase()
  if (name.startsWith("claude-")) return MESSAGES
  if (/^(?:gpt-[5-9]|o\d|codex)/.test(name)) return RESPONSES
  return CHAT
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function runtimeModel(model, base, metadata) {
  const npm = protocolFor(model.id)
  const name = model.id.split("/").at(-1).toLowerCase()
  const reasoning = /^(?:gpt-[5-9]|o\d|codex|claude-|gemini-)|reason|thinking|\br1\b/.test(name)
  const input = positiveInteger(metadata?.inputTokenLimit)
  const output = positiveInteger(metadata?.outputTokenLimit)
  return {
    id: model.id,
    providerID: PROVIDER,
    name: model.id,
    api: { id: model.id, url: `${base}/v1`, npm },
    also: PROTOCOLS.filter((protocol) => protocol !== npm),
    status: "active",
    limit: { context: 0, ...(input ? { input } : {}), output: output ?? 0 },
    capabilities: { toolcall: true, ...(reasoning ? { reasoning: true } : {}) },
    variants: reasoning ? { low: {}, medium: {}, high: {} } : {},
  }
}

function fallback(message) {
  const models = {}
  models[Symbol.for("magpie.fellBack")] = true
  models[Symbol.for("magpie.fellBackWhy")] = message
  return models
}

function messageOf(error) {
  return String(error?.message ?? "Could not reach Monoize").slice(0, 300)
}

const Monoize = async () => ({
  async config(config) {
    config.provider ??= {}
    config.provider[PROVIDER] ??= {
      name: "Monoize",
      npm: CHAT,
      passthrough: true,
      models: {},
    }
  },

  auth: {
    provider: PROVIDER,
    methods: [{
      type: "oauth",
      label: "Monoize API key",
      prompts: [
        {
          type: "text",
          key: "baseURL",
          message: "Monoize address",
          placeholder: "https://monoize.example.com",
          validate(value) {
            try { baseURL(value) } catch (error) { return messageOf(error) }
          },
        },
        {
          type: "password",
          key: "apiKey",
          message: "Monoize API key",
          placeholder: "sk-…",
          validate: (value) => String(value ?? "").trim() ? undefined : "Enter an API key",
        },
      ],
      async authorize(inputs) {
        return {
          url: "",
          instructions: "",
          method: "auto",
          async callback(_code, { signal } = {}) {
            try {
              const base = baseURL(inputs?.baseURL)
              const key = String(inputs?.apiKey ?? "").trim()
              if (!key) throw new Error("Enter an API key")
              await listModels(base, key, signal)
              return { type: "success", key, metadata: { baseURL: base, email: accountName(base, key) } }
            } catch (error) {
              return { type: "failed", error: messageOf(error) }
            }
          },
        }
      },
    }],

    async loader(getAuth) {
      const { base, key } = accountOf(await getAuth())
      return {
        baseURL: `${base}/v1`,
        apiKey: "monoize",
        async fetch(input, init = {}) {
          const url = new URL(input instanceof Request ? input.url : input)
          const allowed = new URL(`${base}/v1/`)
          if (url.origin !== allowed.origin || !url.pathname.startsWith(allowed.pathname)) {
            throw new Error("Magpie sent a request outside this Monoize account's address")
          }
          url.searchParams.delete("key")
          const headers = new Headers(input instanceof Request ? input.headers : undefined)
          new Headers(init.headers).forEach((value, name) => headers.set(name, value))
          headers.delete("x-api-key")
          headers.delete("x-goog-api-key")
          headers.set("authorization", `Bearer ${key}`)
          return fetch(input instanceof Request ? new Request(url, input) : url, { ...init, headers, redirect: "manual" })
        },
      }
    },

    async usage(getAuth, _provider, { signal } = {}) {
      try {
        const { base, key } = accountOf(await getAuth())
        const reply = await readJSON(base, "/api/codex/usage", key, signal)
        if (reply?.credits?.unlimited === true) return { balance: "Unlimited", windows: [] }
        const balance = reply?.credits?.balance
        if (typeof balance !== "string" || !/^-?\d+(?:\.\d+)?$/.test(balance)) {
          throw new Error("Monoize returned an invalid wallet balance")
        }
        // Wallet balance alone does not determine plan or free-model eligibility.
        return { balance: `$${balance}`, windows: [] }
      } catch (error) {
        return { error: messageOf(error), windows: [], ...(error?.signIn ? { signIn: error.signIn } : { signIn: "kept" }) }
      }
    },
  },

  provider: {
    id: PROVIDER,
    async models(_provider, { auth, signal } = {}) {
      if (!auth) return {}
      try {
        const { base, key } = accountOf(auth)
        const [models, limits] = await Promise.all([
          listModels(base, key, signal),
          modelLimits(base, key, signal).catch(() => new Map()),
        ])
        return Object.fromEntries(models.map((model) => [model.id, runtimeModel(model, base, limits.get(model.id))]))
      } catch (error) {
        if (error?.signIn === "expired") throw error
        return fallback(`${messageOf(error)}. Check the address and try again.`)
      }
    },
  },
})

export default { id: PROVIDER, server: Monoize }
