// Model mapping for TokenRouter: endpoint types -> package/base, modalities, and USD prices.
// TokenRouter publishes endpoint types and ratios but no context windows or reasoning levels,
// so those are left at zero/false rather than guessed.

const BASE = "https://api.tokenrouter.com"
const V1 = BASE + "/v1"
const V1BETA = BASE + "/v1beta"

const NPM_ANTHROPIC = "@ai-sdk/anthropic"
const NPM_GOOGLE = "@ai-sdk/google"
const NPM_OPENAI = "@ai-sdk/openai"
const NPM_OPENAI_COMPATIBLE = "@ai-sdk/openai-compatible"

const ANTHROPIC_TYPES = ["anthropic", "anthropic-compatible"]
const OPENAI_TYPES = ["openai", "openai-compatible"]
const IMAGE_TYPES = ["image-generation", "image-edit"]
const VIDEO_TYPES = ["video-generation", "video-fetch"]
// Endpoint types that serve chat; an embeddings row that also serves one of
// these is a chat model, not an embeddings one.
const CHAT_TYPES = ["openai", "openai-response", "anthropic", "anthropic-compatible", "gemini"]

export function endpointSet(row) {
  const list = Array.isArray(row?.supported_endpoint_types) ? row.supported_endpoint_types : []
  return new Set(list.filter((t) => typeof t === "string").map((t) => t.toLowerCase()))
}

function hasAny(set, types) {
  return types.some((t) => set.has(t))
}

function numberOr(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

// anthropic > gemini > openai-response-only > openai-compatible
export function wireOf(row) {
  const set = endpointSet(row)
  if (hasAny(set, ANTHROPIC_TYPES)) return { npm: NPM_ANTHROPIC, url: V1 }
  if (set.has("gemini")) return { npm: NPM_GOOGLE, url: V1BETA }
  if (set.has("openai-response") && !hasAny(set, OPENAI_TYPES)) return { npm: NPM_OPENAI, url: V1 }
  return { npm: NPM_OPENAI_COMPATIBLE, url: V1 }
}

// Packages a request can also be relayed on, excluding the primary one. magpie relays such a
// request to the model's own api.url, so only packages on that base count: the three below
// live under /v1, which a Gemini model's /v1beta is not.
export function alsoOf(row) {
  const wire = wireOf(row)
  if (wire.url !== V1) return [] // Gemini's /v1beta: the packages below all live under /v1
  const set = endpointSet(row)
  const out = []
  if (hasAny(set, ANTHROPIC_TYPES)) out.push(NPM_ANTHROPIC)
  if (set.has("openai-response")) out.push(NPM_OPENAI)
  if (hasAny(set, OPENAI_TYPES)) out.push(NPM_OPENAI_COMPATIBLE)
  return [...new Set(out)].filter((pkg) => pkg !== wire.npm)
}

export function kindsOf(row) {
  const set = endpointSet(row)
  const kinds = { input: ["text"], output: ["text"], tool_call: true, reasoning: false, attachment: false }
  if (hasAny(set, VIDEO_TYPES)) {
    return { ...kinds, input: ["text", "image"], output: ["video"], tool_call: false }
  }
  if (hasAny(set, IMAGE_TYPES)) {
    const input = set.has("image-edit") ? ["text", "image"] : ["text"]
    return { ...kinds, input, output: ["image"], tool_call: false }
  }
  if (set.has("embeddings") && !hasAny(set, CHAT_TYPES)) {
    return { ...kinds, output: [], tool_call: false }
  }
  if (set.has("audio-chat")) {
    return { ...kinds, input: ["text", "audio"], output: ["text", "audio"], tool_call: false }
  }
  return kinds
}

// tiered_pricing keys sometimes carry a stray double quote on either side.
function tieredKeys(id) {
  return [id, `"${id}`, `"${id}"`, `${id}"`]
}

function firstPrice(tier) {
  const unit = Array.isArray(tier) ? tier[0]?.pricePerUnit : tier?.pricePerUnit
  return numberOr(unit, 0)
}

function tieredFor(id, pricing) {
  const table = pricing?.tiered_pricing
  if (!table || typeof table !== "object") return null
  for (const key of tieredKeys(id)) {
    const tier = table[key]
    if (tier && typeof tier === "object") return tier
  }
  return null
}

function priceIdOf(row) {
  if (typeof row?.model_name === "string" && row.model_name) return row.model_name
  if (typeof row?.id === "string" && row.id) return row.id
  return ""
}

// USD per 1M tokens. tiered_pricing wins; otherwise input = model_ratio * 2.
export function costOf(row, pricing) {
  const r = row ?? {}
  const id = priceIdOf(r)
  const tier = id ? tieredFor(id, pricing) : null
  if (tier) {
    return {
      input: firstPrice(tier.input),
      output: firstPrice(tier.output),
      cache: { read: firstPrice(tier.cache_read), write: firstPrice(tier.cache_write) },
    }
  }
  const input = numberOr(r.model_ratio, 0) * 2
  return {
    input,
    output: input * numberOr(r.completion_ratio, 1),
    cache: { read: input * numberOr(r.cache_ratio, 0), write: 0 },
  }
}

function pricedRows(pricing) {
  return Array.isArray(pricing?.data) ? pricing.data : []
}

function findPriced(id, pricing) {
  for (const row of pricedRows(pricing)) {
    if (row && row.model_name === id) return row
  }
  return null
}

// Free only when a pricing row exists and both model_ratio and model_price are <= 0.
function isFree(priced) {
  if (!priced || typeof priced !== "object") return false
  const ratio = numberOr(priced.model_ratio, 0)
  const price = numberOr(priced.model_price, 0)
  return ratio <= 0 && price <= 0
}

function zeroCost() {
  return { input: 0, output: 0, cache: { read: 0, write: 0 } }
}

export function modelOf(id, row, pricing, priced) {
  const set = endpointSet(row)
  const wire = wireOf(row)
  const kinds = kindsOf(row)
  const priceRow = priced ?? findPriced(id, pricing)
  // Image/video models are billed per request upstream; a per-token cost would be a fiction.
  const media = hasAny(set, IMAGE_TYPES) || hasAny(set, VIDEO_TYPES)
  return {
    id,
    name: id,
    api: { id, url: wire.url, npm: wire.npm },
    cost: media ? zeroCost() : costOf(priceRow ?? { model_name: id }, pricing),
    limit: { context: 0, output: 0 },
    tool_call: kinds.tool_call,
    reasoning: false,
    attachment: false,
    modalities: { input: [...kinds.input], output: [...kinds.output] },
    free: isFree(priceRow),
    also: alsoOf(row),
  }
}

export function modelsFrom(catalog, pricing) {
  const rows = Array.isArray(catalog?.data) ? catalog.data : []
  // A null-prototype map keeps a vendor id like "__proto__" an ordinary model
  // instead of a prototype write.
  const models = Object.create(null)
  for (const row of rows) {
    const id = typeof row?.id === "string" ? row.id : ""
    if (!id) continue
    const set = endpointSet(row)
    if (set.size === 1 && set.has("system-one")) continue
    models[id] = modelOf(id, row, pricing, findPriced(id, pricing))
  }
  return models
}
