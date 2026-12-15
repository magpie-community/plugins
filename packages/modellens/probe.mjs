// ModelLens probe core: verify, before real traffic does, which of the
// models magpie's gateway advertises actually answer.
//
// A gateway's /v1/models list is a claim, not evidence: models get
// delisted upstream, quotas run out, keys lose access, and the list
// keeps saying they are there. Routing then discovers it the hard way,
// one failed request at a time (see yetone/magpie#10239: a delisted
// model stayed in a routing group and took 24 requests, 22 of them
// 404, over 35 hours). This sends each advertised chat model one tiny
// real completion and classifies what comes back.
//
// Safety: the tool only ever talks to magpie's own local gateway. The
// address comes from MAGPIE_ADDR and the key from MAGPIE_KEY, both set
// by magpie in the plugin host — never from tool arguments, so no
// agent-chosen URL or environment variable name can turn this into
// secret exfiltration or SSRF.
//
// The full ModelLens (history, evidence-weighted ranking, its own MCP
// server) lives at https://github.com/Greatbeing/modellens — this
// package is the one-shot check, sized for magpie's tools MCP server.

export const MAX_MODELS = 25
export const DEADLINE_MS = 50000 // under magpie's 55s tool timeout
const CONCURRENCY = 5
const DEFAULT_TIMEOUT_MS = 10000
const MAX_TIMEOUT_MS = 20000

// Magpie passes MAGPIE_ADDR (possibly 0.0.0.0:<port> or [::]:<port>)
// and MAGPIE_KEY into the plugin host; same derivation as
// packages/fingerprint/src/config.ts.
export function gatewayBaseUrl(env = process.env) {
  const addr = env.MAGPIE_ADDR?.replace(/^(0\.0\.0\.0|\[::\]):/, "127.0.0.1:")
  return addr ? `http://${addr}/v1` : "http://127.0.0.1:3425/v1"
}

function headers(apiKey) {
  const h = { "content-type": "application/json" }
  if (apiKey) h.authorization = `Bearer ${apiKey}`
  return h
}

const anySignal = (signals) => {
  const live = signals.filter(Boolean)
  return live.length === 1 ? live[0] : AbortSignal.any(live)
}

// Chat models only, mirroring packages/fingerprint/src/gateway.ts:
// /v1/models also advertises embedding/image/audio/rerank models and
// group/* routing groups; a chat completion sent to those would
// report false dead/error entries and waste upstream requests.
// Groups can still be probed by naming them in `models` explicitly.
export function isChatModel(m) {
  if (!m || typeof m.id !== "string" || !m.id || m.id.startsWith("group/")) return false
  if (/^(embedding|image|audio|rerank)(_|$)/.test(m.type || "")) return false
  if (Array.isArray(m.modalities?.output) && !m.modalities.output.includes("text")) return false
  const native = Array.isArray(m.native_endpoints) ? m.native_endpoints : []
  return (
    !native.length ||
    !native.every(
      (endpoint) => typeof endpoint === "string" && /\/(images|embeddings|audio|rerank)\b/.test(endpoint),
    )
  )
}

// One advertised model, one tiny completion. Never throws: every
// outcome is a classification. The key is only ever put in the
// Authorization header — never in the result.
export async function probeOne(baseUrl, model, { apiKey, timeoutMs = DEFAULT_TIMEOUT_MS, signal, fetchImpl = fetch } = {}) {
  const started = Date.now()
  const done = (status, extra = {}) => ({ model, status, latency_ms: Date.now() - started, ...extra })
  let res
  try {
    res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: headers(apiKey),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        stream: false,
      }),
      signal: anySignal([AbortSignal.timeout(timeoutMs), signal]),
    })
  } catch (err) {
    if (signal?.aborted) return done("error", { detail: "aborted" })
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError")
    return done("error", { detail: timedOut ? `timeout after ${timeoutMs}ms` : String((err && err.message) || err) })
  }
  if (!res.ok) {
    // Drain/cancel so the socket is not held open.
    try {
      await res.body?.cancel()
    } catch {}
    if (res.status === 404 || res.status === 410) return done("dead", { http: res.status })
    if (res.status === 429 || res.status === 402) return done("quota_blocked", { http: res.status })
    if (res.status === 401 || res.status === 403) return done("auth", { http: res.status })
    return done("error", { http: res.status })
  }
  let body
  try {
    body = await res.json()
  } catch {
    return done("error", { http: res.status, detail: "200 but not JSON" })
  }
  const message = body && Array.isArray(body.choices) ? body.choices[0]?.message : undefined
  const answered =
    message &&
    (typeof message.content === "string" ||
      typeof message.reasoning_content === "string" ||
      typeof message.reasoning === "string" ||
      typeof message.reasoning_text === "string" ||
      (Array.isArray(message.tool_calls) && message.tool_calls.length > 0))
  if (answered) return done("healthy", { http: res.status })
  return done("error", { http: res.status, detail: "200 but no completion content" })
}

export async function listChatModels(baseUrl, { apiKey, timeoutMs = DEFAULT_TIMEOUT_MS, signal, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${baseUrl}/models`, {
    headers: headers(apiKey),
    signal: anySignal([AbortSignal.timeout(timeoutMs), signal]),
  })
  if (!res.ok) {
    try {
      await res.body?.cancel()
    } catch {}
    throw new Error(`GET ${baseUrl}/models answered HTTP ${res.status}`)
  }
  const body = await res.json()
  const data = body && Array.isArray(body.data) ? body.data : []
  const entries = data.map((m) => (typeof m === "string" ? { id: m } : m)).filter((m) => m && typeof m.id === "string" && m.id)
  const chat = entries.filter(isChatModel).map((m) => m.id)
  return { advertised: entries.length, models: chat, skippedNonChat: entries.length - chat.length }
}

// Probe with bounded concurrency and a total deadline. Workers stop
// taking new models once the caller's signal aborts or the deadline
// passes; whatever finished is returned and the shortfall is said
// out loud, so the tool answers inside magpie's 55s tool timeout
// instead of being cut off by it.
export async function probeModels(baseUrl, models, opts = {}) {
  const results = []
  let next = 0
  const workers = Array.from({ length: Math.min(CONCURRENCY, models.length) }, async () => {
    while (next < models.length) {
      if (opts.signal?.aborted) return
      const model = models[next++]
      const r = await probeOne(baseUrl, model, opts)
      if (r.detail !== "aborted") results.push(r)
    }
  })
  await Promise.all(workers)
  const order = new Map(models.map((m, i) => [m, i]))
  results.sort((a, b) => order.get(a.model) - order.get(b.model))
  return results
}

export async function probe(args = {}, { env = process.env, fetchImpl = fetch, signal, deadlineMs = DEADLINE_MS } = {}) {
  const baseUrl = gatewayBaseUrl(env)
  const apiKey = env.MAGPIE_KEY || undefined
  const asked = Number.isFinite(+args.timeout_ms) && +args.timeout_ms > 0 ? +args.timeout_ms : DEFAULT_TIMEOUT_MS
  const timeoutMs = Math.min(asked, MAX_TIMEOUT_MS)

  // One budget for listing + probing, merged with the caller's abort.
  const budget = anySignal([AbortSignal.timeout(deadlineMs), signal])

  let models = Array.isArray(args.models) ? args.models.filter((m) => typeof m === "string" && m) : []
  let advertised = models.length
  let skippedNonChat = 0
  if (!models.length) {
    const listed = await listChatModels(baseUrl, { apiKey, timeoutMs, signal: budget, fetchImpl })
    advertised = listed.advertised
    skippedNonChat = listed.skippedNonChat
    models = listed.models
  }
  const truncated = models.length > MAX_MODELS
  const batch = truncated ? models.slice(0, MAX_MODELS) : models

  const results = await probeModels(baseUrl, batch, { apiKey, timeoutMs, signal: budget, fetchImpl })
  const counts = {}
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1
  const parts = Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(", ")
  const notes = []
  if (truncated)
    notes.push(`only the first ${MAX_MODELS} of ${models.length} chat models were probed; pass models explicitly to choose`)
  if (skippedNonChat)
    notes.push(`${skippedNonChat} non-chat or group entries skipped (name a group in models to probe it)`)
  if (results.length < batch.length)
    notes.push(
      signal?.aborted
        ? `aborted by caller after ${results.length} of ${batch.length} probes`
        : `deadline of ${deadlineMs}ms reached after ${results.length} of ${batch.length} probes; partial results`,
    )
  return {
    gateway: baseUrl,
    advertised,
    probed: results.length,
    ...(notes.length ? { notes } : {}),
    summary: `${results.length} probed: ${parts || "none"}`,
    counts,
    results,
  }
}
