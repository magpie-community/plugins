// Probe core: check, on request, whether a few named models actually
// answer through magpie's gateway.
//
// A gateway's model list is a claim, not evidence: models get
// delisted upstream, quotas run out, keys lose access. But probing is
// not free — each check is a real completion that spends the user's
// plan quota, and a burst of filler requests across many models is
// exactly the traffic pattern that gets subscription accounts
// flagged. So this package never surveys the advertised list: the
// caller names at most MAX_MODELS models, they are probed one at a
// time, and nothing is sent at all until the user opts in through
// the plugin's allow_probing option (off by default).
//
// Security boundary: the tool takes NO destination and NO credential
// from its arguments. It only ever talks to magpie's own gateway,
// derived from the MAGPIE_ADDR / MAGPIE_KEY the plugin host injects —
// an agent (or a prompt injection) cannot point it at another URL or
// make it read an arbitrary environment variable.

export const MAX_MODELS = 5
const DEFAULT_ADDR = "127.0.0.1:3425"
// Stay comfortably inside magpie's 55s tool timeout: probing stops
// starting new models once the budget is spent and says so.
export const TOTAL_BUDGET_MS = 45000
const MAX_TIMEOUT_MS = 15000
// A one-token cap makes a reasoning model return nothing while it is still
// alive: the budget is spent on thinking and no content comes back. Give it
// room for a short answer plus thinking; the prompt keeps the answer itself
// at a few characters. If it still returns no content, call it error
// (inconclusive), never dead.
export const PROBE_PROMPT = "Reply with exactly: OK"
export const PROBE_MAX_TOKENS = 512

const trimSlash = (u) => String(u).replace(/\/+$/, "")

// MAGPIE_ADDR may be "127.0.0.1:3425", a wildcard bind
// "0.0.0.0:<port>" / "[::]:<port>", or carry a scheme. Wildcards are
// listen addresses, not dial addresses — rewrite them to loopback.
export function gatewayBaseUrl(env = process.env) {
  let addr = String(env.MAGPIE_ADDR || DEFAULT_ADDR).trim()
  addr = addr.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/.*$/, "")
  const m = addr.match(/^(?:\[(.*)\]|([^:]*))(?::(\d+))?$/)
  let host = (m && (m[1] || m[2])) || "127.0.0.1"
  const port = (m && m[3]) || "3425"
  if (host === "0.0.0.0" || host === "::" || host === "*" || host === "") host = "127.0.0.1"
  const shown = host.includes(":") ? `[${host}]` : host
  return `http://${shown}:${port}/v1`
}

function headers(apiKey) {
  const h = { "content-type": "application/json" }
  if (apiKey) h.authorization = `Bearer ${apiKey}`
  return h
}

function combineSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(Math.max(1, timeoutMs))
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

// One named model, one tiny completion. Never throws: every
// outcome is a classification. The key is only ever put in the
// Authorization header — never in the result.
export async function probeOne(baseUrl, model, { apiKey, timeoutMs = 15000, fetchImpl = fetch, signal } = {}) {
  const started = Date.now()
  const done = (status, extra = {}) => ({ model, status, latency_ms: Date.now() - started, ...extra })
  let res
  try {
    res = await fetchImpl(`${trimSlash(baseUrl)}/chat/completions`, {
      method: "POST",
      headers: headers(apiKey),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: PROBE_PROMPT }],
        max_tokens: PROBE_MAX_TOKENS,
        stream: false,
      }),
      signal: combineSignal(signal, timeoutMs),
    })
  } catch (err) {
    if (signal && signal.aborted) return done("error", { detail: "aborted by caller" })
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError")
    return done("error", { detail: timedOut ? `timeout after ${timeoutMs}ms` : String((err && err.message) || err) })
  }
  if (!res.ok) {
    // Release the socket instead of holding it open unread.
    try { await res.body?.cancel() } catch { /* already closed */ }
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
  const choice = body && Array.isArray(body.choices) ? body.choices[0] : undefined
  const msg = (choice && choice.message) || {}
  const answered =
    typeof msg.content === "string" ||
    typeof msg.reasoning_content === "string" ||
    typeof msg.reasoning === "string" ||
    typeof msg.reasoning_text === "string" ||
    (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0)
  if (answered) return done("healthy", { http: res.status })
  return done("error", { http: res.status, detail: "200 but no completion content" })
}

// Probe serially, preserving order, inside a total deadline. Models
// not started before the deadline/abort are reported, never silently
// dropped. Serial on purpose: parallel filler requests across models
// are the pattern upstream abuse systems flag.
export async function probeModels(baseUrl, models, opts = {}) {
  const { signal, budgetMs = TOTAL_BUDGET_MS, timeoutMs = 15000 } = opts
  const deadline = Date.now() + budgetMs
  const results = []
  const notProbed = []
  for (const model of models) {
    const remaining = deadline - Date.now()
    if ((signal && signal.aborted) || remaining <= 0) {
      notProbed.push(model)
      continue
    }
    results.push(await probeOne(baseUrl, model, {
      ...opts,
      timeoutMs: Math.min(timeoutMs, remaining),
    }))
  }
  return { results, notProbed }
}

export async function probe(args = {}, { env = process.env, fetchImpl = fetch, signal, budgetMs = TOTAL_BUDGET_MS, allowProbing = false } = {}) {
  // Opt-in first, before any network traffic: probing spends the
  // user's quota, so the user — not the agent — decides it may run.
  if (!allowProbing) {
    return {
      probed: 0,
      results: [],
      refused:
        "probing is off: it spends your plan quota, so it runs only with your opt-in. " +
        "Turn it on in magpie with: magpie plugin options modellens '{\"allow_probing\": true}'",
      summary: "0 probed: allow_probing is off",
    }
  }
  // Explicit list only. No models named means nothing is sent — the
  // advertised list is never enumerated or probed wholesale.
  const models = Array.isArray(args.models)
    ? [...new Set(args.models.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim()))]
    : []
  if (!models.length) {
    return {
      probed: 0,
      results: [],
      refused: `name the models to check explicitly (1 to ${MAX_MODELS}); there is no probe-everything mode`,
      summary: "0 probed: no models named",
    }
  }
  if (models.length > MAX_MODELS) {
    return {
      probed: 0,
      results: [],
      refused: `at most ${MAX_MODELS} models per call; you named ${models.length}. Split the check or pick the few that matter`,
      summary: `0 probed: ${models.length} models named, cap is ${MAX_MODELS}`,
    }
  }
  // Destination and credential come only from the host-injected env.
  // Any base_url / api_key / api_key_env in args is ignored by design.
  const baseUrl = gatewayBaseUrl(env)
  const apiKey = env.MAGPIE_KEY || undefined
  const timeoutMs = Math.min(
    Number.isFinite(+args.timeout_ms) && +args.timeout_ms > 0 ? +args.timeout_ms : MAX_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  )

  const { results, notProbed } = await probeModels(baseUrl, models, { apiKey, timeoutMs, fetchImpl, signal, budgetMs })
  const counts = {}
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1
  const parts = Object.entries(counts).map(([st, n]) => `${n} ${st}`).join(", ")
  return {
    base_url: baseUrl,
    probed: results.length,
    ...(notProbed.length ? { not_probed: notProbed, not_probed_reason: signal && signal.aborted ? "aborted by caller" : `total budget of ${budgetMs}ms spent` } : {}),
    summary: `${results.length} probed: ${parts || "none"}${notProbed.length ? `; ${notProbed.length} not probed` : ""}`,
    counts,
    results,
  }
}
