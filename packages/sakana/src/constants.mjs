export const PROVIDER_ID = "sakana"
export const PROVIDER_NAME = "Sakana AI (Bridge)"
export const DEFAULT_BASE_URL = "https://chat.sakana.ai"
export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36"

export const UPSTREAM_NAMAZU = "sakana-namazu"
export const UPSTREAM_FUGU_MAX = "fugu-max"
export const CHAT_CONTEXT_WINDOW = 262_144
export const DEFAULT_OUTPUT_LIMIT = 32_768

export const OPTION_KEYS = {
  TOOL_BRIDGE: "tool_bridge",
  WEB_SEARCH: "web_search",
  AUTO_CLEANUP: "auto_cleanup",
}

export const DEFAULT_MODELS = [
  {
    id: "fugu-max",
    name: "Fugu Max",
    upstreamId: UPSTREAM_FUGU_MAX,
    reasoning: false,
    tool_call: true,
    attachment: false,
    temperature: true,
    limit: { context: CHAT_CONTEXT_WINDOW, output: DEFAULT_OUTPUT_LIMIT },
    modalities: { input: ["text"], output: ["text"] },
    description: "Fugu Max — Sakana Chat orchestrator (256K context on chat.sakana.ai; login required).",
  },
  {
    id: "namazu-v6.3",
    name: "Namazu v6.3",
    upstreamId: UPSTREAM_NAMAZU,
    reasoning: true,
    tool_call: true,
    attachment: false,
    temperature: true,
    limit: { context: CHAT_CONTEXT_WINDOW, output: DEFAULT_OUTPUT_LIMIT },
    modalities: { input: ["text"], output: ["text"] },
    description: "Namazu — Sakana Chat dialogue model with reasoning enabled (upstream: sakana-namazu, 256K context).",
  },
  {
    id: "namazu-v6.3-no-thinking",
    name: "Namazu v6.3 (No Thinking)",
    upstreamId: UPSTREAM_NAMAZU,
    reasoning: false,
    tool_call: true,
    attachment: false,
    temperature: true,
    limit: { context: CHAT_CONTEXT_WINDOW, output: DEFAULT_OUTPUT_LIMIT },
    modalities: { input: ["text"], output: ["text"] },
    description: "Namazu with reasoning/thinking disabled (upstream: sakana-namazu, 256K context).",
  },
]

const MODEL_ALIASES = {
  fugu: "fugu-max",
  "fugu-max": "fugu-max",
  "fugu max": "fugu-max",
  "sakana-fugu": "fugu-max",
  "sakana-fugu-max": "fugu-max",
  namazu: "namazu-v6.3",
  sakana: "namazu-v6.3",
  "sakana-namazu": "namazu-v6.3",
  "namazu-v6.3": "namazu-v6.3",
  "namazu-no-thinking": "namazu-v6.3-no-thinking",
  "sakana-no-thinking": "namazu-v6.3-no-thinking",
  "sakana-namazu-no-thinking": "namazu-v6.3-no-thinking",
  "namazu-v6.3-no-thinking": "namazu-v6.3-no-thinking",
}

export function stripProviderPrefix(modelId) {
  const raw = String(modelId || "").trim()
  if (raw.toLowerCase().startsWith(`${PROVIDER_ID}/`)) {
    return raw.slice(PROVIDER_ID.length + 1).trim()
  }
  return raw
}

export function resolveModelId(modelId) {
  const stripped = stripProviderPrefix(modelId)
  if (!stripped) return "fugu-max"
  return MODEL_ALIASES[stripped] ?? MODEL_ALIASES[stripped.toLowerCase()] ?? stripped
}

export function toUpstreamModelId(modelId) {
  const resolved = resolveModelId(modelId)
  const base = resolved.replace(/-no-thinking$/i, "")
  if (base === "fugu-max") return UPSTREAM_FUGU_MAX
  if (base === "namazu-v6.3" || base === "sakana-namazu" || base === "namazu") {
    return UPSTREAM_NAMAZU
  }
  return base
}

export function isThinkingModel(modelId) {
  const resolved = resolveModelId(modelId)
  if (resolved.toLowerCase().includes("-no-thinking")) return false
  return toUpstreamModelId(resolved) !== UPSTREAM_FUGU_MAX
}

export function getModelContextWindow(modelId) {
  const found = findModel(modelId)
  return found?.limit?.context ?? CHAT_CONTEXT_WINDOW
}

export function findModel(modelId) {
  const resolved = resolveModelId(modelId)
  return DEFAULT_MODELS.find((m) => m.id === resolved || m.upstreamId === resolved)
}

export function buildConfigModels() {
  const out = {}
  for (const m of DEFAULT_MODELS) {
    out[m.id] = {
      id: m.id,
      name: m.name,
      attachment: m.attachment,
      reasoning: m.reasoning,
      temperature: m.temperature,
      tool_call: m.tool_call,
      limit: { ...m.limit },
      modalities: {
        input: [...m.modalities.input],
        output: [...m.modalities.output],
      },
    }
  }
  return out
}

export function buildRuntimeModel(provider, model, providerId = PROVIDER_ID) {
  return {
    id: model.id,
    providerID: providerId,
    name: model.name,
    api: {
      id: model.id,
      url: provider?.api || DEFAULT_BASE_URL,
      npm: "@ai-sdk/openai-compatible",
    },
    capabilities: {
      temperature: Boolean(model.temperature),
      reasoning: Boolean(model.reasoning),
      attachment: Boolean(model.attachment),
      toolcall: Boolean(model.tool_call),
      input: {
        text: true,
        audio: false,
        image: Boolean(model.attachment),
        video: false,
        pdf: false,
      },
      output: {
        text: true,
        audio: false,
        image: false,
        video: false,
        pdf: false,
      },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { ...model.limit },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-09-01",
  }
}
