export const BASE = "https://api.tokenrouter.com"
export const V1 = BASE + "/v1"
export const V1BETA = BASE + "/v1beta"

const MAX_MESSAGE = 300
const MASK_HEAD = 6
const MASK_TAIL = 3
// A key barely longer than the visible affixes would stay almost readable, so
// short keys are hidden whole.
const MASK_SHORT = 16
const FALLBACK_MESSAGE = "请求 TokenRouter 失败"

export function normalizeKey(v) {
  if (typeof v !== "string") return ""
  return v.trim().replace(/^bearer\s+/i, "").trim()
}

export function maskKey(key) {
  const k = normalizeKey(key)
  if (!k) return ""
  if (k.length <= MASK_SHORT) return "…"
  return k.slice(0, MASK_HEAD) + "…" + k.slice(-MASK_TAIL)
}

export function visibleAffixes(masked) {
  const m = typeof masked === "string" ? masked.trim() : ""
  const first = m.indexOf("*")
  if (first < 0) return { prefix: m, suffix: "" }
  return { prefix: m.slice(0, first), suffix: m.slice(m.lastIndexOf("*") + 1) }
}

export function maskMatches(key, masked) {
  const k = normalizeKey(key)
  const m = typeof masked === "string" ? masked.trim() : ""
  if (!k || !m) return false
  if (!m.includes("*")) return k === m
  const { prefix, suffix } = visibleAffixes(m)
  // Both sides must be visible: one visible side alone matches almost any key
  // of that shape.
  if (!prefix || !suffix) return false
  if (!k.startsWith(prefix) || !k.endsWith(suffix)) return false
  // A mask that shows the whole key (or overlaps itself) proves nothing.
  if (prefix.length + suffix.length >= k.length) return false
  return true
}

export function scrub(text, secrets = []) {
  let out = text == null ? "" : String(text)
  const list = (Array.isArray(secrets) ? secrets : [])
    .filter((s) => typeof s === "string" && s.length > 0)
    .sort((a, b) => b.length - a.length)
  for (const secret of list) out = out.split(secret).join("***")
  out = out.trim()
  return out.length > MAX_MESSAGE ? out.slice(0, MAX_MESSAGE - 1) + "…" : out
}

export async function readBody(res) {
  if (!res) return null
  try {
    if (typeof res.json === "function") return (await res.json()) ?? null
    if (typeof res.text === "function") {
      const text = await res.text()
      return text ? JSON.parse(text) : null
    }
  } catch {
    return null
  }
  return null
}

export function vendorMessage(body, fallback = FALLBACK_MESSAGE) {
  const fb = typeof fallback === "string" && fallback ? fallback : FALLBACK_MESSAGE
  if (!body || typeof body !== "object") return fb
  const candidates = [body.error?.message, body.message, body.error, body.msg, body.detail]
  for (const value of candidates) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return fb
}
