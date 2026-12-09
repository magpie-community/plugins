// The SearchApi call: Google's web results as JSON (https://www.searchapi.io/docs/google).
const BASE = "https://www.searchapi.io/api/v1/search"

// Only the key the caller gives: the tool passes SEARCHAPI_API_KEY, the search entry the key magpie keeps.
export const keyOf = (key) => {
  const k = typeof key === "string" ? key.trim() : ""
  if (!k) throw new Error("SearchApi needs an API key")
  return k
}

// Google with no page for the query is HTTP 200 with this error and no organic_results.
const NO_RESULTS = /didn't return any results/i

// Reads a reply: the JSON, or an error carrying its `error` and the HTTP status (401 is
// {"error":"Invalid API key."}). An empty search is an empty list, not an error.
export async function unwrap(r) {
  let body = null
  try {
    body = await r.json()
  } catch {}
  const message = typeof body?.error === "string" ? body.error : ""
  if (!r.ok || !body || typeof body !== "object") {
    throw Object.assign(new Error(message || `SearchApi answered ${r.status}`), { status: r.status })
  }
  if (!Array.isArray(body.organic_results)) {
    if (!message || NO_RESULTS.test(message)) return { ...body, organic_results: [] }
    throw new Error(message)
  }
  return body
}

export async function search({ query, count, page, key, signal }) {
  const params = new URLSearchParams({ engine: "google", q: String(query) })
  // num, 1 to 10: how many results come back
  const n = Math.trunc(Number(count))
  if (n >= 1) params.set("num", String(Math.min(10, n)))
  // page, 1-based
  const p = Math.trunc(Number(page))
  if (p > 1) params.set("page", String(p))
  const r = await fetch(`${BASE}?${params}`, {
    headers: { authorization: `Bearer ${keyOf(key)}` },
    signal,
  })
  return unwrap(r)
}
