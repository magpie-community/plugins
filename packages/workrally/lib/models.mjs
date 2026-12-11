// The catalogue WorkRally serves an account.
//
// `GET /api/wuji/desktopModels` answers with the desktop app's built-in models
// (id, displayName, contextLength, maxOutputTokens, supportsTools,
// supportsImages, supportsReasoning, reasoningEfforts, inputPricePerM, ...).
// This module turns that into the OpenCode/Magpie model map and caches it per
// account for `MODELS_CACHE_MS`.

import {
  CLIENT_HEADERS,
  FALLBACK_MODELS,
  MODELS_CACHE_MS,
  MODELS_PATH,
  ORIGIN,
} from "./config.mjs"
import { cookieHeaderOf } from "./cookies.mjs"

const fallBack = Symbol.for("magpie.fellBack")
const fallBackWhy = Symbol.for("magpie.fellBackWhy")

/** Treat `true`, "true" and 1 the same; anything else is not a capability. */
export function asBool(value) {
  if (typeof value === "boolean") return value
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") return value.trim().toLowerCase() === "true"
  return false
}

function positiveNumber(value) {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined
}

/**
 * One `/api/wuji/desktopModels` entry → a Magpie model.
 * Returns null for entries that can never be chosen directly.
 */
export function mapModel(raw, displayNames = {}) {
  if (!raw || typeof raw !== "object") return null
  const id = typeof raw.id === "string" ? raw.id.trim() : ""
  if (!id || id === "auto") return null
  // Entries a user added by hand point somewhere else; they are not ours.
  if (raw.isExternal === true) return null
  const name = [raw.displayName, raw.name, displayNames[id]].find((v) => typeof v === "string" && v.trim()) ?? id
  const context = positiveNumber(raw.contextLength) ?? 0
  const output = positiveNumber(raw.maxOutputTokens) ?? 0
  const images = asBool(raw.supportsImages)
  const effort = Array.isArray(raw.reasoningEfforts)
    ? raw.reasoningEfforts.filter((e) => typeof e === "string" && e.trim())
    : []
  const price = typeof raw.inputPricePerM === "number" && raw.inputPricePerM >= 0 ? raw.inputPricePerM : undefined

  const model = {
    id,
    name: String(name).trim(),
    limit: { context, output },
    reasoning: asBool(raw.supportsReasoning),
    tool_call: asBool(raw.supportsTools),
    modalities: { input: images ? ["text", "image"] : ["text"], output: ["text"] },
    tag: "WorkRally",
  }
  if (effort.length) model.variants = Object.fromEntries(effort.map((e) => [e, {}]))
  if (price !== undefined) model.cost = { input: price, output: 0, cache: { read: 0, write: 0 } }
  return model
}

/** The fallback catalogue in the same shape, for a signed-out provider. */
export function fallbackModelMap() {
  return Object.fromEntries(
    Object.entries(FALLBACK_MODELS).map(([id, m]) => [id, { ...m, id, modalities: { ...m.modalities } }]),
  )
}

/** Mark a list as "this is the fallback, and here is why", as magpie expects. */
export function markFallback(list, why) {
  list[fallBack] = true
  if (why) list[fallBackWhy] = why
  return list
}

export function isFallback(list) {
  return Boolean(list?.[fallBack])
}

/** Map a whole desktopModels payload; returns null when it is not a list. */
export function mapModelList(payload) {
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : null
  if (!rows) return null
  const known = {}
  for (const [id, m] of Object.entries(FALLBACK_MODELS)) if (m?.name) known[id] = m.name
  const out = {}
  for (const row of rows) {
    const model = mapModel(row, known)
    if (model) out[model.id] = model
  }
  // A live list of only filtered-out entries is not usable; keep the fallback.
  return Object.keys(out).length ? out : null
}

/** GET /api/wuji/desktopModels → payload JSON (throws on transport failure). */
export async function fetchModelPayload(cookie, { signal, baseUrl = ORIGIN } = {}) {
  const res = await fetch(`${baseUrl}${MODELS_PATH}`, {
    method: "GET",
    headers: { accept: "application/json", cookie: cookieHeaderOf(cookie), ...CLIENT_HEADERS },
    signal,
  })
  return { status: res.status, ok: res.ok, json: await res.json().catch(() => null) }
}

// accountId → { at, models }
const cache = new Map()

export function cacheModels(accountId, models) {
  if (!accountId || !models) return models
  cache.set(accountId, { at: Date.now(), models })
  return models
}

export function cachedModels(accountId, now = Date.now()) {
  const hit = cache.get(accountId)
  if (!hit) return null
  if (now - hit.at > MODELS_CACHE_MS) {
    cache.delete(accountId)
    return null
  }
  return hit.models
}

export function clearModelCache(accountId) {
  if (accountId) cache.delete(accountId)
  else cache.clear()
}