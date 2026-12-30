import {
  DEFAULT_BASE_URL,
  buildAuthHeaders,
  createTurnMemory,
  detectClientProtocol,
  executeInteractionsRequest,
  geminiGeneration,
  isOfficialGoogleBase,
  normalizeInteractionsBase,
  resolveUpstreamModel,
  stripModelPrefix,
} from "./protocol.mjs"

const PROVIDER_ID = "gemini-interactions"
const PRIMARY_NPM = "@ai-sdk/openai"
const ALSO_NPMS = ["@ai-sdk/openai-compatible", "@ai-sdk/anthropic"]
const DEFAULT_TIMEOUT_MS = 15000
const NON_CHAT_MODEL_RE =
  /(?:embedding|embed|aqa|imagen|veo|lyria|tts|native-audio|audio|live|robotics|computer-use|decision|image-generation|-image(?:-|$)|bison|gecko)/i

const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value)

const urlOf = (input) => (typeof input === "string" ? input : input instanceof URL ? input.href : (input?.url ?? String(input)))

const variantsOf = (levels) => Object.fromEntries(levels.map((level) => [level, { reasoningEffort: level }]))

const BOOTSTRAP_SPECS = [
  { id: "gemini-4-neon", name: "Gemini 4 Neon", context: 1048576, output: 65536, efforts: ["minimal", "low", "medium", "high", "xhigh"] },
  { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", context: 1048576, output: 65536, efforts: ["minimal", "low", "medium", "high", "xhigh"] },
  { id: "gemini-4-carbon", name: "Gemini 4 Carbon", context: 1048576, output: 65536, efforts: ["minimal", "low", "medium", "high", "xhigh"] },
  { id: "gemini-3.1-pro-preview", name: "Gemini 3.1 Pro Preview", context: 1048576, output: 65536, efforts: ["low", "medium", "high"] },
  { id: "gemini-3-pro-preview", name: "Gemini 3 Pro Preview", context: 1048576, output: 65536, efforts: ["low", "medium", "high"] },
  { id: "gemini-3-flash-preview", name: "Gemini 3 Flash Preview", context: 1048576, output: 65536, efforts: ["minimal", "low", "medium", "high"] },
  { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", context: 1048576, output: 65536, efforts: ["low", "medium", "high"] },
  { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", context: 1048576, output: 65536, efforts: ["minimal", "low", "medium", "high"] },
]

const BOOTSTRAP_BY_ID = Object.fromEntries(BOOTSTRAP_SPECS.map((spec) => [spec.id, spec]))

function prettyModelName(modelId) {
  return String(modelId)
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => (/^\d/.test(word) ? word : word[0].toUpperCase() + word.slice(1)))
    .join(" ")
}

function inferEfforts(modelId) {
  const known = BOOTSTRAP_BY_ID[modelId]
  if (known) return known.efforts
  const lower = String(modelId).toLowerCase()
  const generation = geminiGeneration(lower)
  if (generation >= 4) return ["minimal", "low", "medium", "high", "xhigh"]
  if (generation === 3) {
    return lower.includes("flash") ? ["minimal", "low", "medium", "high"] : ["low", "medium", "high"]
  }
  if (/^gemini-2\.5(?:-|$)/.test(lower)) {
    return lower.includes("flash") ? ["minimal", "low", "medium", "high"] : ["low", "medium", "high"]
  }
  if (generation === 1 || generation === 2) {
    return lower.includes("thinking") ? ["low", "medium", "high"] : []
  }
  return ["low", "medium", "high", "xhigh"]
}

function inferLimits(modelId) {
  const known = BOOTSTRAP_BY_ID[modelId]
  if (known) return { context: known.context, output: known.output }
  return { context: 1048576, output: 65536 }
}

function buildModelRow(spec) {
  const modelId = stripModelPrefix(typeof spec === "string" ? spec : spec?.id)
  const known = BOOTSTRAP_BY_ID[modelId]
  const defaultLimits = inferLimits(modelId)
  const context = Number.isInteger(spec?.context) && spec.context > 0 ? spec.context : defaultLimits.context
  const output = Number.isInteger(spec?.output) && spec.output > 0 ? spec.output : defaultLimits.output
  const efforts = Array.isArray(spec?.efforts)
    ? spec.efforts.filter((entry) => typeof entry === "string" && entry.trim())
    : inferEfforts(modelId)
  const reasoning = typeof spec?.reasoning === "boolean" ? spec.reasoning : efforts.length > 0
  const image = typeof spec?.image === "boolean" ? spec.image : true
  const displayName =
    (typeof spec?.name === "string" && spec.name.trim()) ||
    known?.name ||
    prettyModelName(modelId)
  const inputModalities = image ? ["text", "image"] : ["text"]
  return {
    id: modelId,
    name: displayName,
    limit: { context, output },
    reasoning,
    tool_call: true,
    modalities: { input: inputModalities, output: ["text"] },
    capabilities: {
      reasoning,
      toolcall: true,
      attachment: image,
      input: { text: true, image },
      output: { text: true },
    },
    also: [...ALSO_NPMS],
    ...(reasoning && efforts.length > 0 ? { variants: variantsOf(efforts) } : {}),
  }
}

function normalizePluginConfig(pluginOptions, providerOptions) {
  const merged = {
    ...(isRecord(providerOptions) ? providerOptions : {}),
    ...(isRecord(pluginOptions) ? pluginOptions : {}),
  }
  const rawBase = merged.baseUrl ?? merged.baseURL ?? ""
  const baseUrl = normalizeInteractionsBase(typeof rawBase === "string" ? rawBase : "")
  const authHeader =
    typeof merged.authHeader === "string" && merged.authHeader.trim() ? merged.authHeader.trim() : "x-goog-api-key"
  const modelMap = {}
  if (isRecord(merged.modelMap)) {
    for (const [logicalId, upstreamId] of Object.entries(merged.modelMap)) {
      if (typeof upstreamId === "string" && logicalId.trim() && upstreamId.trim()) {
        modelMap[stripModelPrefix(logicalId)] = upstreamId.trim()
      }
    }
  }
  const customModels = []
  const customUpstreamMap = {}
  if (Array.isArray(merged.models)) {
    for (const entry of merged.models) {
      if (typeof entry === "string" && entry.trim()) {
        customModels.push({ id: stripModelPrefix(entry) })
      } else if (isRecord(entry) && typeof entry.id === "string" && entry.id.trim()) {
        const cleanId = stripModelPrefix(entry.id)
        customModels.push({ ...entry, id: cleanId })
        if (typeof entry.upstream === "string" && entry.upstream.trim()) {
          customUpstreamMap[cleanId] = entry.upstream.trim()
        }
      }
    }
  }
  for (const mappedId of Object.keys(modelMap)) {
    if (!customModels.some((entry) => entry.id === mappedId)) {
      customModels.push({ id: mappedId })
    }
  }
  const extraHeaders = {}
  if (isRecord(merged.headers)) {
    for (const [headerName, headerValue] of Object.entries(merged.headers)) {
      if (typeof headerValue === "string" && headerName.trim()) {
        extraHeaders[headerName.trim()] = headerValue
      }
    }
  }
  const modelsTimeoutMs =
    Number.isFinite(merged.modelsTimeoutMs) && merged.modelsTimeoutMs > 0 ? Number(merged.modelsTimeoutMs) : DEFAULT_TIMEOUT_MS
  return {
    baseUrl,
    authHeader,
    modelMap,
    customModels,
    customUpstreamMap,
    extraHeaders,
    modelsTimeoutMs,
  }
}

function buildConfiguredCatalog(cfg) {
  const rows = {}
  const hasCustomBase = !isOfficialGoogleBase(cfg.baseUrl)
  if (hasCustomBase && cfg.customModels.length > 0) {
    for (const spec of cfg.customModels) {
      rows[spec.id] = buildModelRow(spec)
    }
    return rows
  }
  for (const spec of BOOTSTRAP_SPECS) {
    rows[spec.id] = buildModelRow(spec)
  }
  for (const spec of cfg.customModels) {
    rows[spec.id] = buildModelRow(spec)
  }
  return rows
}

function isChatGeminiModel(entry) {
  if (!isRecord(entry) || typeof entry.name !== "string") return false
  const modelId = stripModelPrefix(entry.name)
  if (!/^gemini-/i.test(modelId)) return false
  if (NON_CHAT_MODEL_RE.test(modelId)) return false
  if (Array.isArray(entry.supportedGenerationMethods) && entry.supportedGenerationMethods.length > 0) {
    const methods = entry.supportedGenerationMethods.map((method) => String(method).toLowerCase())
    if (!methods.includes("generatecontent") && !methods.includes("createinteraction")) return false
  }
  return true
}

async function fetchOfficialModels(fetchImpl, cfg, apiKey) {
  const headers = buildAuthHeaders(apiKey, cfg.authHeader, cfg.extraHeaders)
  headers.delete("content-type")
  headers.set("accept", "application/json")
  return fetchImpl(`${cfg.baseUrl}/models?pageSize=1000`, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(cfg.modelsTimeoutMs),
    redirect: "error",
  })
}

function readHeaderCaseInsensitive(headersInit, targetName) {
  if (!headersInit) return ""
  const wanted = targetName.toLowerCase()
  if (headersInit instanceof Headers) {
    return headersInit.get(wanted) ?? ""
  }
  if (Array.isArray(headersInit)) {
    for (const pair of headersInit) {
      if (Array.isArray(pair) && String(pair[0]).toLowerCase() === wanted) return String(pair[1] ?? "")
    }
    return ""
  }
  if (isRecord(headersInit)) {
    for (const [key, value] of Object.entries(headersInit)) {
      if (key.toLowerCase() === wanted && value !== undefined) return String(value)
    }
  }
  return ""
}

function createPlugin({ fetchImpl = globalThis.fetch, pluginOptions = {} } = {}) {
  const memory = createTurnMemory()
  const levelFallbackCache = new Map()
  const bootConfig = normalizePluginConfig(pluginOptions, {})

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER_ID] ??= {
        name: "Gemini Interactions",
        npm: PRIMARY_NPM,
        api: bootConfig.baseUrl,
        models: buildConfiguredCatalog(bootConfig),
      }
    },

    auth: {
      provider: PROVIDER_ID,
      methods: [{ type: "api", label: "Gemini Interactions API key", placeholder: "AIza…" }],
      async loader(getAuth, provider) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        const cfg = normalizePluginConfig(pluginOptions, provider?.options)
        return {
          baseURL: cfg.baseUrl,
          apiKey: auth.key,
          async fetch(input, init = {}) {
            const currentAuth = (await getAuth()) ?? auth
            const apiKey = currentAuth?.type === "api" && currentAuth.key ? currentAuth.key : auth.key
            const targetUrl = urlOf(input)
            const protocol = detectClientProtocol(targetUrl)
            if (!protocol) {
              const passthroughHeaders = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
              const authHeaders = buildAuthHeaders(apiKey, cfg.authHeader, cfg.extraHeaders)
              authHeaders.delete("content-type")
              for (const [key, value] of authHeaders.entries()) passthroughHeaders.set(key, value)
              return fetchImpl(input, { ...init, headers: passthroughHeaders })
            }

            let rawBody = ""
            if (typeof init.body === "string") {
              rawBody = init.body
            } else if (init.body instanceof Uint8Array || init.body instanceof ArrayBuffer) {
              rawBody = new TextDecoder().decode(init.body)
            } else if (input instanceof Request) {
              rawBody = await input.text()
            }

            let requestBody
            try {
              requestBody = JSON.parse(rawBody)
            } catch {
              return new Response(
                JSON.stringify({ error: { message: "Request body must be valid JSON", type: "invalid_request_error" } }),
                { status: 400, headers: { "content-type": "application/json; charset=utf-8" } },
              )
            }

            const reqHeaders = init.headers ?? (input instanceof Request ? input.headers : undefined)
            const sessionKey = readHeaderCaseInsensitive(reqHeaders, "x-magpie-session")
            const headerEffort = readHeaderCaseInsensitive(reqHeaders, "x-magpie-effort")
            const logicalModel = typeof requestBody.model === "string" ? requestBody.model : ""
            const upstreamModel = resolveUpstreamModel(logicalModel, cfg.modelMap, cfg.customUpstreamMap)

            return executeInteractionsRequest({
              protocol,
              requestBody,
              logicalModel: logicalModel || upstreamModel,
              upstreamModel,
              baseUrl: cfg.baseUrl,
              apiKey,
              authHeader: cfg.authHeader,
              extraHeaders: cfg.extraHeaders,
              sessionKey,
              headerEffort,
              signal: init.signal ?? (input instanceof Request ? input.signal : undefined),
              fetchImpl,
              memory,
              levelFallbackCache,
            })
          },
        }
      },
      async usage(getAuth, provider) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        const cfg = normalizePluginConfig(pluginOptions, provider?.options)
        if (!isOfficialGoogleBase(cfg.baseUrl)) {
          return { plan: "Custom Interactions endpoint", windows: [] }
        }
        let res
        try {
          const headers = buildAuthHeaders(auth.key, cfg.authHeader, cfg.extraHeaders)
          headers.delete("content-type")
          headers.set("accept", "application/json")
          res = await fetchImpl(`${cfg.baseUrl}/models?pageSize=1`, {
            method: "GET",
            headers,
            signal: AbortSignal.timeout(cfg.modelsTimeoutMs),
            redirect: "error",
          })
        } catch (error) {
          return {
            error: `Gemini Interactions unreachable: ${error?.cause?.code || error?.message || "network error"}`,
            windows: [],
          }
        }
        if (res.status === 401 || res.status === 403) {
          return {
            error: `Gemini Interactions refused this key (HTTP ${res.status}); sign in again`,
            signIn: "expired",
            windows: [],
          }
        }
        if (!res.ok) return { error: `Gemini Interactions answered HTTP ${res.status}`, windows: [] }
        return { plan: "Google AI Studio API key", windows: [] }
      },
    },

    provider: {
      id: PROVIDER_ID,
      async models(provider, { auth } = {}) {
        const cfg = normalizePluginConfig(pluginOptions, provider?.options)
        if (auth?.type !== "api" || !auth.key) return provider?.models ?? buildConfiguredCatalog(cfg)
        if (!isOfficialGoogleBase(cfg.baseUrl)) {
          return cfg.customModels.length > 0 ? buildConfiguredCatalog(cfg) : (provider?.models ?? buildConfiguredCatalog(cfg))
        }
        let res
        try {
          res = await fetchOfficialModels(fetchImpl, cfg, auth.key)
        } catch {
          return provider?.models ?? buildConfiguredCatalog(cfg)
        }
        if (res.status === 401 || res.status === 403) {
          throw Object.assign(new Error(`Gemini Interactions refused this key (HTTP ${res.status}); sign in again`), {
            signIn: "expired",
          })
        }
        if (!res.ok) return provider?.models ?? buildConfiguredCatalog(cfg)
        let body
        try {
          body = await res.json()
        } catch {
          throw new Error("Gemini Interactions sent invalid JSON for /models")
        }
        if (!Array.isArray(body?.models)) {
          throw new Error("Gemini Interactions sent no models list")
        }
        const rows = {}
        for (const entry of body.models) {
          if (!isChatGeminiModel(entry)) continue
          const modelId = stripModelPrefix(entry.name)
          rows[modelId] = buildModelRow({
            id: modelId,
            name: typeof entry.displayName === "string" && entry.displayName.trim() ? entry.displayName.trim() : undefined,
            context: Number.isInteger(entry.inputTokenLimit) && entry.inputTokenLimit > 0 ? entry.inputTokenLimit : undefined,
            output: Number.isInteger(entry.outputTokenLimit) && entry.outputTokenLimit > 0 ? entry.outputTokenLimit : undefined,
          })
        }
        for (const spec of cfg.customModels) {
          rows[spec.id] = buildModelRow(spec)
        }
        return Object.keys(rows).length > 0 ? rows : (provider?.models ?? buildConfiguredCatalog(cfg))
      },
    },
  }
}

export const GeminiInteractionsPlugin = async (_input, options) => createPlugin({ pluginOptions: options })

export const _internal = {
  PROVIDER_ID,
  PRIMARY_NPM,
  ALSO_NPMS,
  DEFAULT_BASE_URL,
  BOOTSTRAP_SPECS,
  createPlugin,
  buildModelRow,
  normalizePluginConfig,
  buildConfiguredCatalog,
  isChatGeminiModel,
}
