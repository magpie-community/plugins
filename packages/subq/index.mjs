// SubQ (subq.ai) for OpenCode and magpie.
//
// SubQ serves an OpenAI-compatible API at https://api.subq.ai/v1: one API key
// signs every request (Authorization: Bearer), Savant answers chat completions,
// and GET /v1/models lists the catalog a key can use. Snap, SubQ's other model
// line, answers the Decisions API (POST /v1/systemone) only, which is not
// OpenAI-compatible: asked for a completion it returns 400 "does not support
// completions requests", so this provider leaves it out.
//
// Savant always reasons before it answers and always samples at temperature 1.
// Its request rules are 400s, not defaults: any temperature but 1, any attempt
// to turn reasoning off, logprobs and the other unsupported parameters, forcing
// a tool call, and a response_format other than json_schema. The fetch below
// rewrites only what an agent can't help sending (temperature, reasoning off,
// max_completion_tokens, a forced tool_choice, over-long stop sequences,
// store); every other refused field goes as sent, so SubQ's 400 names it.
//
// The reasoning comes back in `reasoning`, a SubQ field that
// @ai-sdk/openai-compatible doesn't read (it reads `reasoning_content`), so an
// answer is rewritten with `reasoning_content` beside it, in JSON and in
// streamed deltas.

const ID = "subq"
const BASE = "https://api.subq.ai/v1"
// The credit balance (and the invoices) live in the console alone: the wallet
// API behind it wants the console's own session, not an API key.
const CONSOLE = "https://console.subq.ai/billing"

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v)
const urlOf = (input) => (typeof input === "string" ? input : input instanceof URL ? input.href : (input?.url ?? String(input)))

// Documented limits and names, from docs.subq.ai/using-the-api/models. 1.4
// reads 4M tokens in one request and counts its answer and its reasoning
// against a 128,000-token output cap. `-latest` points at the newest version.
//
// A Savant version the docs don't list here yet keeps unknown limits (0):
// understating a window makes an agent compact early, while overstating one
// turns a request into a 400 context_length_exceeded.
const SAVANT = { context: 4000000, output: 128000 }
const MODELS = {
  "subq-savant-1.4": { name: "SubQ Savant 1.4" },
  "subq-savant-latest": { name: "SubQ Savant Latest" },
}

// SubQ prices the Savant family, not a version (subq.ai/pricing, read
// 2026-12-23: "SubQ Savant, per 1M tokens", "at the same price for any prompt
// length"): $0.10 an input million, $0.50 an output million and $0.01 a
// cached-input million, so every Savant model, a new version too, bills at it.
// These are the list prices; the page's "50% off through December 27th" is a
// promotion.
const SAVANT_COST = { input: 0.1, output: 0.5, cache_read: 0.01 }

// The chat models SubQ serves are its Savant line (docs.subq.ai/using-the-api/
// models: Savant's endpoints are Chat Completions and Responses; Snap is the
// Decisions model). Matching the family, rather than listing ids, keeps a new
// version and its `-latest` alias in the catalog.
const CHAT = /^subq-savant(-|$)/

// The efforts SubQ takes and the levels agents pick. `minimal`, `medium` and
// `xhigh` are accepted for OpenAI compatibility and run as low, high and max;
// "none" is not reasoning off, which Savant never does, but its least
// reasoning, which is `low` (docs.subq.ai/endpoints/chat-completions-api).
const EFFORTS = { none: "low", minimal: "low", low: "low", medium: "high", high: "high", xhigh: "max", max: "max" }
const VARIANTS = Object.fromEntries(["low", "high", "max"].map((e) => [e, { reasoningEffort: e }]))


// pretty names a model the docs don't list: subq-savant-1.5 → SubQ Savant 1.5
function pretty(id) {
  const words = id.replace(/^subq-/, "").split("-")
  return "SubQ " + words.map((w) => (w === "latest" ? "(latest)" : w[0].toUpperCase() + w.slice(1))).join(" ")
}

const effortOf = (value) => (typeof value === "string" ? EFFORTS[value.trim().toLowerCase()] : undefined)

// normalize rewrites a chat completions body the way SubQ takes it.
function normalize(body) {
  // Temperature is fixed at 1: any other value is a 400 unsupported_value,
  // checked before the key is. The model samples at 1 whatever it said.
  if (body.temperature !== undefined && body.temperature !== 1) delete body.temperature

  // Reasoning cannot be turned off, through either field (400 unsupported_value
  // for reasoning_effort, reasoning.effort or reasoning.enabled false). An
  // effort SubQ doesn't know is dropped, leaving the model its default.
  const asked =
    effortOf(body.reasoning_effort) ??
    (isObj(body.reasoning)
      ? body.reasoning.enabled === false
        ? "low"
        : (effortOf(body.reasoning.effort) ?? (body.reasoning.enabled === true ? "high" : undefined))
      : undefined)
  if (asked) body.reasoning_effort = asked
  else delete body.reasoning_effort
  delete body.reasoning

  // max_tokens caps the answer and the reasoning together: Chat Completions
  // takes max_tokens (its docs say so), and max_completion_tokens, which the
  // Responses API spells max_output_tokens, is not a field here.
  if (body.max_completion_tokens !== undefined) {
    if (body.max_tokens === undefined) body.max_tokens = body.max_completion_tokens
    delete body.max_completion_tokens
  }

  // None of the parameters SubQ doesn't serve is rewritten: logprobs,
  // top_logprobs, logit_bias, audio, web_search_options, functions,
  // function_call, modalities and response_format go as the caller sent them.
  // SubQ accepts their empty forms and answers a real value with a 400
  // unsupported_parameter that names the field (checked live: "functions is
  // deprecated and not supported. Use tools and tool_choice."). Dropping one
  // instead would serve an answer without what was asked for, and say nothing.

  // A tool call can be allowed or refused, never forced ("required" and a named
  // function are not supported).
  if (body.tool_choice !== undefined && body.tool_choice !== "auto" && body.tool_choice !== "none") body.tool_choice = "auto"

  // Up to four stop sequences, each at most 256 characters. A longer one is
  // dropped rather than cut: a prefix would stop generation at a place the
  // caller never asked for.
  if (Array.isArray(body.stop)) {
    body.stop = body.stop.filter((s) => typeof s === "string" && s !== "" && s.length <= 256).slice(0, 4)
    if (!body.stop.length) delete body.stop
  } else if (typeof body.stop === "string" && body.stop.length > 256) delete body.stop

  // `store` is not a field of this endpoint (conversation state is the
  // Responses API's), so it is dropped rather than sent for nothing.
  delete body.store

  return body
}

// tagReasoning copies SubQ's `reasoning` to `reasoning_content`, the field
// @ai-sdk/openai-compatible reads (and the OpenAI SDKs declare), on a message
// an answer carries or on a streamed delta. It reports whether it changed one.
function tagReasoning(event) {
  let changed = false
  for (const choice of Array.isArray(event?.choices) ? event.choices : []) {
    for (const part of [choice?.delta, choice?.message]) {
      if (!isObj(part) || typeof part.reasoning !== "string" || !part.reasoning) continue
      if (part.reasoning_content !== undefined) continue
      part.reasoning_content = part.reasoning
      changed = true
    }
  }
  return changed
}

// taggedEvents rewrites a server-sent event stream line by line, keeping every
// other byte: an event whose JSON gained reasoning_content is written again,
// and a partial line waits for the chunk that completes it.
function taggedEvents(body) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let pending = ""
  const line = (text) => {
    const trimmed = text.trim()
    if (!trimmed.startsWith("data:")) return text
    const payload = trimmed.slice(5).trim()
    if (!payload || payload === "[DONE]") return text
    let event
    try {
      event = JSON.parse(payload)
    } catch {
      return text
    }
    return tagReasoning(event) ? `data: ${JSON.stringify(event)}\n` : text
  }
  return body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true })
        let at
        while ((at = pending.indexOf("\n")) >= 0) {
          controller.enqueue(encoder.encode(line(pending.slice(0, at + 1))))
          pending = pending.slice(at + 1)
        }
      },
      flush(controller) {
        pending += decoder.decode()
        if (pending) controller.enqueue(encoder.encode(line(pending)))
      },
    }),
  )
}

// tagAnswer rewrites the answers of the chat completions endpoint and leaves
// every other response — an error, another content type — exactly as SubQ sent
// it. fetch decodes the body, so its wire encoding and length no longer apply.
async function tagAnswer(res) {
  if (!res.ok || !res.body) return res
  const type = (res.headers.get("content-type") ?? "").toLowerCase()
  const headers = new Headers(res.headers)
  if (type.includes("text/event-stream")) {
    headers.delete("content-encoding")
    headers.delete("content-length")
    return new Response(taggedEvents(res.body), { status: res.status, statusText: res.statusText, headers })
  }
  if (!type.includes("json")) return res
  const text = await res.text()
  let answer
  try {
    answer = JSON.parse(text)
  } catch {
    answer = undefined
  }
  if (!isObj(answer) || !tagReasoning(answer)) return new Response(text, { status: res.status, statusText: res.statusText, headers })
  headers.delete("content-encoding")
  headers.delete("content-length")
  return new Response(JSON.stringify(answer), { status: res.status, statusText: res.statusText, headers })
}

// one model in both the config hook's shape (top-level fields) and the models
// hook's (capabilities). Every Savant model reasons, calls tools and reads
// images (docs.subq.ai/using-the-api/models).
function row(id, name) {
  return {
    id,
    name: name ?? MODELS[id]?.name ?? pretty(id),
    limit: MODELS[id] ? { ...SAVANT } : { context: 0, output: 0 },
    reasoning: true,
    tool_call: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    capabilities: {
      reasoning: true,
      toolcall: true,
      attachment: true,
      input: { text: true, image: true },
      output: { text: true },
    },
    variants: VARIANTS,
    cost: { ...SAVANT_COST },
  }
}

function createPlugin({ fetchImpl = globalThis.fetch, magpie } = {}) {
  const send = (input, init) => fetchImpl(input, init)
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // `??=` keeps a provider the user configured in plugins.json.
      cfg.provider[ID] ??= {
        name: "SubQ",
        npm: "@ai-sdk/openai-compatible", // chat completions
        api: BASE,
        models: Object.fromEntries(Object.keys(MODELS).map((id) => [id, row(id)])),
      }
    },

    auth: {
      provider: ID,
      methods: [{ type: "api", label: "SubQ API key", placeholder: "console.subq.ai/api-keys" }],
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        return {
          baseURL: BASE,
          apiKey: auth.key,
          // The request into what SubQ takes, the answer's reasoning into the
          // field agents read. Another endpoint, or another body, goes as is.
          async fetch(input, init) {
            if (!/\/chat\/completions$/.test(urlOf(input))) return send(input, init)
            return tagAnswer(await send(input, normalizedBody(init)))
          },
        }
      },
      // SubQ bills a prepaid credit balance per request and publishes nothing
      // that reads it: the wallet behind console.subq.ai wants the console's own
      // session (an Auth0 token, not an API key). GET /v1/files answers 401 to a
      // key it refuses and 200 to one it takes, reads nothing and bills nothing,
      // so it is what this checks. A key SubQ refuses marks the account for
      // sign-in again; the balance is the console page the card's button opens.
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        let res
        try {
          res = await send(`${BASE}/files?limit=1`, {
            headers: { authorization: `Bearer ${auth.key}`, accept: "application/json" },
            signal: AbortSignal.timeout(15000),
            redirect: "error",
          })
        } catch (error) {
          return { error: `SubQ unreachable: ${error?.cause?.code || error?.message || "network error"}`, windows: [] }
        }
        if (res.status === 401) return { error: "SubQ refused this key (HTTP 401); sign in again", signIn: "expired", windows: [] }
        if (!res.ok) return { error: `SubQ answered HTTP ${res.status}`, windows: [] }
        return {
          plan: "Pay as you go",
          windows: [],
          // A magpie that shows card buttons says so; an older one, and OpenCode,
          // have no magpie input and ignore the field.
          ...(magpie?.cardActions ? { actions: [{ id: "balance", label: "Balance in the console" }] } : {}),
        }
      },
      // The balance is the console's to show: this opens its billing page, where
      // the credit balance and the invoices are.
      async action(getAuth, provider, { id } = {}) {
        if (id === "balance") return { url: CONSOLE }
        throw new Error(`SubQ has no "${id}" action`)
      },
    },

    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        if (auth?.type !== "api" || !auth.key) return provider.models
        // The catalog answers without a key too, so a refused key is the first
        // request's to report (401 invalid_api_key there marks the account).
        let res
        try {
          res = await send(`${BASE}/models`, {
            headers: { authorization: `Bearer ${auth.key}`, accept: "application/json" },
            signal: AbortSignal.timeout(15000),
            redirect: "error",
          })
        } catch {
          // A network failure keeps the previous list, like a non-2xx answer.
          return provider.models
        }
        if (!res.ok) return provider.models
        let body
        try {
          body = await res.json()
        } catch {
          throw new Error("SubQ sent no model list")
        }
        if (!Array.isArray(body?.data) || body.data.some((m) => typeof m?.id !== "string" || !m.id)) {
          throw new Error("SubQ sent no model list")
        }
        // Snap is left out: it serves the Decisions API, not completions.
        const chat = body.data.filter((m) => CHAT.test(m.id))
        return Object.fromEntries(chat.map((m) => [m.id, row(m.id, typeof m.name === "string" && m.name ? m.name : undefined)]))
      },
    },
  }
}

// normalizedBody parses the JSON body an agent sent and rewrites it; anything
// else (bytes, a GET, a body SubQ's own SDKs made) is passed through untouched.
function normalizedBody(init) {
  if (typeof init?.body !== "string") return init
  let body
  try {
    body = JSON.parse(init.body)
  } catch {
    return init
  }
  if (!isObj(body)) return init
  return { ...init, body: JSON.stringify(normalize(body)) }
}

// The plugin is the only exported function; magpie calls every exported
// function as a plugin, so tests reach the internals through this object.
export const SubQPlugin = async (input) => createPlugin({ magpie: input?.magpie })
export const _internal = { createPlugin, normalize, normalizedBody, tagReasoning, taggedEvents, tagAnswer, row, pretty, MODELS, SAVANT, SAVANT_COST, CHAT, EFFORTS, VARIANTS, BASE, CONSOLE }
