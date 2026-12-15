// ModelLens probe core: verify, before real traffic does, which of the
// models a gateway advertises actually answer.
//
// A gateway's /v1/models list is a claim, not evidence: models get
// delisted upstream, quotas run out, keys lose access, and the list
// keeps saying they are there. Routing then discovers it the hard way,
// one failed request at a time (see yetone/magpie#10239: a delisted
// model stayed in a routing group and took 24 requests, 22 of them
// 404, over 35 hours). This sends each advertised model one tiny real
// completion and classifies what comes back.
//
// The full ModelLens (history, evidence-weighted ranking, its own MCP
// server) lives at https://github.com/Greatbeing/modellens — this
// package is the one-shot check, sized for magpie's tools MCP server.

export const DEFAULT_BASE_URL = "http://127.0.0.1:3425/v1"
export const MAX_MODELS = 50
const CONCURRENCY = 5

const trimSlash = (u) => String(u).replace(/\/+$/, "")

function headers(apiKey) {
  const h = { "content-type": "application/json" }
  if (apiKey) h.authorization = `Bearer ${apiKey}`
  return h
}

// One advertised model, one tiny completion. Never throws: every
// outcome is a classification. The api key is only ever put in the
// Authorization header — never in the result.
export async function probeOne(baseUrl, model, { apiKey, timeoutMs = 15000, fetchImpl = fetch } = {}) {
  const started = Date.now()
  const done = (status, extra = {}) => ({ model, status, latency_ms: Date.now() - started, ...extra })
  let res
  try {
    res = await fetchImpl(`${trimSlash(baseUrl)}/chat/completions`, {
      method: "POST",
      headers: headers(apiKey),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        stream: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError")
    return done("error", { detail: timedOut ? `timeout after ${timeoutMs}ms` : String(err && err.message || err) })
  }
  if (res.status === 404 || res.status === 410) return done("dead", { http: res.status })
  if (res.status === 429 || res.status === 402) return done("quota_blocked", { http: res.status })
  if (res.status === 401 || res.status === 403) return done("auth", { http: res.status })
  if (!res.ok) return done("error", { http: res.status })
  let body
  try {
    body = await res.json()
  } catch {
    return done("error", { http: res.status, detail: "200 but not JSON" })
  }
  const choice = body && Array.isArray(body.choices) ? body.choices[0] : undefined
  const content = choice && choice.message ? choice.message.content : undefined
  const reasoning = choice && choice.message ? choice.message.reasoning_content : undefined
  if (typeof content === "string" || typeof reasoning === "string") return done("healthy", { http: res.status })
  return done("error", { http: res.status, detail: "200 but no completion content" })
}

export async function listModels(baseUrl, { apiKey, timeoutMs = 15000, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${trimSlash(baseUrl)}/models`, {
    headers: headers(apiKey),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) throw new Error(`GET ${trimSlash(baseUrl)}/models answered HTTP ${res.status}`)
  const body = await res.json()
  const data = body && Array.isArray(body.data) ? body.data : []
  return data.map((m) => (typeof m === "string" ? m : m && m.id)).filter((id) => typeof id === "string" && id)
}

// Probe a list of models with bounded concurrency, preserving order.
export async function probeModels(baseUrl, models, opts = {}) {
  const results = new Array(models.length)
  let next = 0
  const workers = Array.from({ length: Math.min(CONCURRENCY, models.length) }, async () => {
    while (next < models.length) {
      const i = next++
      results[i] = await probeOne(baseUrl, models[i], opts)
    }
  })
  await Promise.all(workers)
  return results
}

export async function probe(args = {}, { env = process.env, fetchImpl = fetch } = {}) {
  const baseUrl = trimSlash(args.base_url || DEFAULT_BASE_URL)
  const timeoutMs = Number.isFinite(+args.timeout_ms) && +args.timeout_ms > 0 ? +args.timeout_ms : 15000
  // The key itself never travels through tool arguments unless the
  // caller insists; naming an environment variable is the clean way.
  const apiKey = args.api_key || (args.api_key_env ? env[args.api_key_env] : undefined)

  let models = Array.isArray(args.models) ? args.models.filter((m) => typeof m === "string" && m) : []
  let advertised = models.length
  if (!models.length) {
    models = await listModels(baseUrl, { apiKey, timeoutMs, fetchImpl })
    advertised = models.length
  }
  const truncated = models.length > MAX_MODELS
  const probed = truncated ? models.slice(0, MAX_MODELS) : models

  const results = await probeModels(baseUrl, probed, { apiKey, timeoutMs, fetchImpl })
  const counts = {}
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1
  const parts = Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(", ")
  return {
    base_url: baseUrl,
    advertised,
    probed: probed.length,
    ...(truncated ? { truncated: `only the first ${MAX_MODELS} of ${advertised} advertised models were probed; pass models explicitly to choose` } : {}),
    summary: `${probed.length} probed: ${parts || "none"}`,
    counts,
    results,
  }
}
