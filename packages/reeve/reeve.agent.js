// Magpie agent plugin for Reeve.
// Runs in magpie's moejs sandbox: keep it self-contained standard JavaScript with no imports.

const ICON = "https://raw.githubusercontent.com/MokitaStark/reeve-releases/main/assets/logo/reeve-mark-512.png"
const FORBIDDEN_MODEL_KEYS = new Set(["__proto__", "constructor", "prototype"])

function toPricePerMillion(perToken) {
  if (perToken == null || perToken === "") return undefined
  const value = Number(perToken)
  if (!Number.isFinite(value) || value < 0) return undefined
  return Math.round(value * 1_000_000 * 1e6) / 1e6
}

function normalizeLimits(model) {
  const rawContext = Number(model?.context)
  const contextWindow =
    Number.isFinite(rawContext) && rawContext >= 2048 && rawContext <= 4_000_000
      ? Math.floor(rawContext)
      : 256_000

  const rawOutput = Number(model?.output)
  let maxOutputTokens =
    Number.isFinite(rawOutput) && rawOutput >= 1 && rawOutput <= 1_000_000
      ? Math.floor(rawOutput)
      : 128_000

  if (maxOutputTokens >= contextWindow) {
    maxOutputTokens = Math.max(1, Math.floor(contextWindow / 2))
  }

  return { contextWindow, maxOutputTokens }
}

export const agent = {
  id: "reeve",
  name: "Reeve",
  bin: "reeve",
  dir: "~/.config/reeve",
  config: "~/.config/reeve/models.json",
  format: "json",
  model: "defaultModel",
  merge: ["models"],
  ua: ["reeve"],
  icon: ICON,
  notice: "Reeve reads the updated config automatically; the next turn will use the selected model.",
}

export function own({ config } = {}) {
  const entries = config?.models && typeof config.models === "object" ? Object.values(config.models) : []
  return entries
    .filter((m) => m && m.source === "reeve" && typeof m.id === "string" && m.id)
    .map((m) => ({
      value: m.id,
      model: m.model || m.name || m.id,
      direct: m.vendor || m.provider || "Reeve",
    }))
}

export function connect({ gateway, models = [] } = {}) {
  const baseUrl = typeof gateway?.v1 === "string" ? gateway.v1.trim() : ""
  if (!baseUrl || !/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(baseUrl)) {
    throw new Error("gateway.v1 must be a valid http:// or https:// URL")
  }
  const apiKey = typeof gateway?.key === "string" ? gateway.key : ""
  const mergedModels = Object.create(null)
  const list = Array.isArray(models) ? models : []
  for (const item of list) {
    if (!item || typeof item.id !== "string" || !item.id.trim()) continue
    const id = item.id.trim()
    if (FORBIDDEN_MODEL_KEYS.has(id)) continue
    const { contextWindow, maxOutputTokens } = normalizeLimits(item)
    const entry = {
      id,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : id,
      provider: "openai-compatible",
      contextWindow,
      maxOutputTokens,
    }
    const inputPrice = toPricePerMillion(item.pricing?.prompt)
    const outputPrice = toPricePerMillion(item.pricing?.completion)
    const cacheReadPrice = toPricePerMillion(item.pricing?.input_cache_read)
    const cacheWritePrice = toPricePerMillion(item.pricing?.input_cache_write)
    if (inputPrice !== undefined) entry.inputPrice = inputPrice
    if (outputPrice !== undefined) entry.outputPrice = outputPrice
    if (cacheReadPrice !== undefined) entry.cacheReadPrice = cacheReadPrice
    if (cacheWritePrice !== undefined) entry.cacheWritePrice = cacheWritePrice
    mergedModels[id] = entry
  }

  return {
    "gateway.baseUrl": baseUrl,
    "gateway.apiKey": apiKey,
    models: { ...mergedModels },
  }
}
