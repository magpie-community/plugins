// What the WorkRally LLM proxy actually receives.
//
// The proxy (`/api/llmproxy/chat/completions`) speaks the OpenAI chat API, but
// the desktop app never sends a bare body: its Venus stream interceptor wraps
// it. This module reproduces that wrapping so a request from any agent looks
// like the app's own.
//
// From WorkRally 0.9.25 (`resources/app.asar`, `.vite/build/main.js`):
//
//   billing identity  z9() / resolveBuiltinRequest:
//     project_id  "" (added when the caller has none)
//     session_id  conversation uuid
//     run_id      per-request uuid
//     agent_id    "workrally-desktop"   (and agentId, the same)
//     source      "main" | "subagent" | "compact" | ...
//     query       conversation id, when there is one
//   extra_params      per model family (ModelParamsAdapter):
//     claude      thinking_enabled + reasoning_effort "high" (when the model
//                 reasons and is not "...-external")
//     deepseek    same, via the Venus private naming
//     glm/chatglm/qwen/kimi/minimax/hy3/hunyuan   thinking_enabled
//     gemini      reasoning_effort "medium" for gemini-3*
//                 (Venus ignores reasoning_effort for minimax-m3 and gpt-5.5+)
//   temperature       thinking models send 1 unless the model is "...-external"
//                     or claude; claude models omit it entirely
//   top_p             dropped while thinking
//   tool_choice       required/any/object → "auto" while thinking
//   max_tokens        gpt-5+ → max_completion_tokens; clamped to ≥ 1, default 8192
//   cache breakpoints anthropic-style `cache_control` for claude models
//   schema clean-up   Gemini-compatible tool schemas for gemini models
//
// Only the last of those rewrites is lossy, so it happens on every request;
// everything else is additive and is skipped when the agent already set it.

import {
  AGENT_ID,
  AGENT_SOURCES,
  CHAT_PATH,
  CLIENT_HEADERS,
  LLM_PROXY_PATH,
  ORIGIN,
  PROXY_BEARER,
} from "./config.mjs"
import { cookieHeaderOf } from "./cookies.mjs"

const DEFAULT_OUTPUT_TOKENS = 8192

// ---------------------------------------------------------------- ids

export function newId(prefix = "") {
  const uuid = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(16).slice(2).padEnd(32, "0")
  return prefix ? `${prefix}-${uuid}` : uuid
}

// ---------------------------------------------------- model families

const FAMILIES = [
  ["claude", "claude"],
  ["gemini", "gemini"],
  ["gpt", "gpt"],
  ["o1", "gpt"],
  ["o3", "gpt"],
  ["o4", "gpt"],
  ["kimi", "kimi"],
  ["deepseek", "deepseek"],
  ["glm", "glm"],
  ["chatglm", "glm"],
  ["hunyuan", "hunyuan"],
  ["hy3", "hunyuan"],
  ["minimax", "minimax"],
  ["qwen", "qwen"],
]

/** Strip a vendor prefix ("anthropic/claude-…") and map to a family. */
export function modelFamily(modelId) {
  if (!modelId) return "other"
  const bare = String(modelId).trim().split("/").pop() ?? ""
  const lower = bare.toLowerCase()
  for (const [prefix, family] of FAMILIES) if (lower.startsWith(prefix)) return family
  return "other"
}

export function isClaude(modelId) {
  if (!modelId) return false
  const bare = String(modelId).trim().split("/").pop() ?? ""
  return modelFamily(bare.replace(/^(?:[a-z]{2}\.)?anthropic\./i, "")) === "claude"
}

export function isGemini(modelId) {
  return modelFamily(modelId) === "gemini"
}

export function isExternal(modelId) {
  return /-external$/i.test(String(modelId ?? ""))
}

/** minimax-m3 / gpt-5.5+ take no `reasoning_effort` on the Venus chat route. */
export function dropsReasoningEffort(modelId) {
  if (!modelId) return false
  const bare = String(modelId).trim().split("/").pop() ?? ""
  if (/^minimax-m3(?:-external)?$/i.test(bare)) return true
  const m = /^gpt-(\d+)(?:\.(\d+))?/i.exec(bare)
  if (!m) return false
  const major = Number(m[1])
  const minor = m[2] ? Number(m[2]) : 0
  return major === 5 && minor >= 5
}

function gptMajor(modelId) {
  const m = /^gpt-(\d+)/i.exec(String(modelId ?? "").trim().split("/").pop() ?? "")
  return m ? Number(m[1]) : 0
}

/** WorkRally's own reasoning profiles for `auto` route names. */
const REASONING_PROFILES = [
  { match: /^(?:deepseek-v4|glm-5|glm-4\.6)/i, efforts: ["low", "high", "max"] },
  { match: /^gpt-5/i, efforts: ["minimal", "low", "medium", "high"] },
  { match: /^(?:hy4|hunyuan)/i, efforts: ["low", "high"] },
]

/**
 * The effort actually sent: the agent's choice if the model offers it,
 * otherwise the model's default. `efforts` comes from the catalogue.
 */
export function resolveReasoningEffort(agentEffort, { model, efforts, fallbackEffort } = {}) {
  const wanted = String(agentEffort ?? "").trim().toLowerCase()
  const list = Array.isArray(efforts) && efforts.length ? efforts.map((e) => String(e).toLowerCase()) : null
  if (wanted && list && list.includes(wanted)) return wanted
  if (wanted && !list) return wanted
  if (fallbackEffort) return String(fallbackEffort).toLowerCase()
  if (list) return list[0] === "low" && list.length > 1 ? list[1] : list[0]
  const profile = REASONING_PROFILES.find((p) => p.match.test(String(model ?? "")))
  return profile ? profile.efforts.at(-1) ?? null : null
}

// ---------------------------------------------------- extra params

/**
 * The `extra_params` the desktop app merges for a model.
 * `thinking` is whether the request ends up in thinking mode.
 */
export function modelExtraParams(model, { reasoningEffort, reasoning, thinking = true } = {}) {
  if (!model || isExternal(model) || !thinking) return {}
  const family = modelFamily(model)
  const extra = {}
  switch (family) {
    case "claude":
    case "deepseek":
      if (reasoning !== false) {
        extra.thinking_enabled = true
        extra.reasoning_effort = "high"
      }
      break
    case "glm":
    case "qwen":
    case "kimi":
    case "minimax":
    case "hunyuan":
      if (reasoning !== false) extra.thinking_enabled = true
      break
    case "gemini":
      if (reasoning !== false && /^gemini-3/i.test(String(model))) extra.reasoning_effort = "medium"
      break
    default:
      break
  }
  if (dropsReasoningEffort(model)) delete extra.reasoning_effort
  if (reasoningEffort) extra.reasoning_effort = reasoningEffort
  return extra
}

// ---------------------------------------------------- body wrapping

const CACHE_CONTROL = { type: "ephemeral" }

function cacheMark(block) {
  if (!block || typeof block !== "object") return false
  block.cache_control = { ...CACHE_CONTROL }
  return true
}

/** Gemini tool-schema rules: no $schema/additionalProperties, enums as strings. */
export function sanitizeSchema(node) {
  if (!node || typeof node !== "object") return node
  if (Array.isArray(node)) {
    for (const item of node) sanitizeSchema(item)
    return node
  }
  delete node.$schema
  delete node.additionalProperties
  if (Array.isArray(node.enum)) {
    node.enum = node.enum.map((v) => (typeof v === "string" ? v : v === null ? "null" : JSON.stringify(v)))
    if (node.type === "number" || node.type === "integer" || node.type === "boolean") node.type = "string"
  }
  if (node.type === "array" && (node.items === undefined || node.items === null)) node.items = { type: "string" }
  if (node.properties && typeof node.properties === "object") {
    for (const key of Object.keys(node.properties)) sanitizeSchema(node.properties[key])
  }
  if (node.items) sanitizeSchema(node.items)
  for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) if (node[key]) sanitizeSchema(node[key])
  for (const key of ["$defs", "definitions"]) {
    const defs = node[key]
    if (defs && typeof defs === "object") for (const k of Object.keys(defs)) sanitizeSchema(defs[k])
  }
  return node
}

/** Apply the desktop app's parameter normalisation to a chat body, in place. */
export function normalizeChatBody(body) {
  if (!body || typeof body !== "object") return body
  const model = typeof body.model === "string" ? body.model : ""
  const extraParams = body.extra_params && typeof body.extra_params === "object" ? body.extra_params : {}
  const thinking =
    body.thinking_enabled === true ||
    body.enable_thinking === true ||
    extraParams.thinking_enabled === true ||
    body.thinking === true ||
    typeof body.reasoning_effort === "string" ||
    typeof extraParams.reasoning_effort === "string"

  // Thinking mode pins temperature to 1 and drops top_p.
  if (thinking && !isClaude(model)) {
    if (body.temperature !== 1) body.temperature = 1
    if (body.top_p !== undefined) delete body.top_p
  }
  // Claude models omit temperature altogether.
  if (isClaude(model)) delete body.temperature

  if (isExternal(model) && body.temperature !== 1) body.temperature = 1
  if (gptMajor(model) >= 5 && body.temperature !== 1) body.temperature = 1
  if (gptMajor(model) >= 5 && body.max_tokens !== undefined && body.max_completion_tokens === undefined) {
    body.max_completion_tokens = body.max_tokens
    delete body.max_tokens
  }

  // A forced tool call is not supported while thinking.
  const choice = body.tool_choice
  if (thinking && (choice === "required" || choice === "any" || (choice && typeof choice === "object"))) {
    body.tool_choice = "auto"
  }

  if (isClaude(model)) applyClaudeCache(body)
  if (isGemini(model)) {
    for (const m of Array.isArray(body.messages) ? body.messages : []) {
      if (!m || (m.content !== "" && m.content !== null && m.content !== undefined)) continue
      if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) m.content = null
      else m.content = " "
    }
    for (const t of Array.isArray(body.tools) ? body.tools : []) {
      if (t?.function?.parameters) sanitizeSchema(t.function.parameters)
    }
  }
  return body
}

/** Anthropic-style cache breakpoints on the last stable blocks. */
function applyClaudeCache(body) {
  const tools = Array.isArray(body.tools) ? body.tools : []
  const lastTool = tools[tools.length - 1]?.function
  if (lastTool && typeof lastTool === "object") cacheMark(lastTool)

  const messages = Array.isArray(body.messages) ? body.messages : []
  const system = messages.find((m) => m && m.role === "system")
  if (system) {
    if (typeof system.content === "string") {
      if (system.content.trim()) {
        system.content = [{ type: "text", text: system.content, cache_control: { ...CACHE_CONTROL } }]
      }
    } else if (Array.isArray(system.content) && system.content.length) {
      cacheMark(system.content[system.content.length - 1])
    }
  }
  const toolTurns = messages.filter((m) => m && m.role === "tool")
  const lastToolTurn = toolTurns[toolTurns.length - 1]
  if (lastToolTurn) cacheMark(Array.isArray(lastToolTurn.content) ? lastToolTurn.content.at(-1) : null)
  const userTurns = messages.filter((m) => m && m.role === "user")
  const lastUser = userTurns[userTurns.length - 1]
  if (lastUser && lastUser !== lastToolTurn) cacheMark(Array.isArray(lastUser.content) ? lastUser.content.at(-1) : null)
}

/** Clamp an output-token request the way the app does. */
export function clampOutputTokens(...candidates) {
  for (const c of candidates) {
    if (typeof c === "number" && Number.isFinite(c) && c > 0) return Math.trunc(c)
  }
  return DEFAULT_OUTPUT_TOKENS
}

/**
 * Wrap an OpenAI chat body the way the desktop app does.
 * ctx: { sessionId, runId, source, projectId, reasoningEffort, reasoning, model }
 */
export function venusWrapBody(body, ctx = {}) {
  const wrapped = body && typeof body === "object" ? { ...body } : {}
  const model = typeof wrapped.model === "string" ? wrapped.model : ctx.model

  wrapped.project_id ??= ctx.projectId ?? ""
  wrapped.session_id ??= ctx.sessionId ?? newId()
  wrapped.run_id ??= ctx.runId ?? newId()
  wrapped.agent_id ??= AGENT_ID
  wrapped.agentId ??= AGENT_ID
  wrapped.source ??= AGENT_SOURCES[ctx.source] ?? AGENT_SOURCES.main
  if (ctx.sessionId ?? ctx.conversationId) wrapped.query ??= ctx.sessionId ?? ctx.conversationId

  const existing =
    wrapped.extra_params && typeof wrapped.extra_params === "object" ? wrapped.extra_params : {}
  const extra = modelExtraParams(model, {
    reasoningEffort: ctx.reasoningEffort,
    reasoning: ctx.reasoning,
    thinking: true,
  })
  const merged = { ...extra, ...existing }
  if (Object.keys(merged).length) wrapped.extra_params = merged

  const thinking = wrapped.extra_params?.thinking_enabled === true || typeof wrapped.extra_params?.reasoning_effort === "string"
  if (thinking && wrapped.thinking_enabled === undefined) {
    // The app keeps thinking state in extra_params; keep the body clean.
    delete wrapped.thinking_enabled
  }
  wrapped.max_tokens = clampOutputTokens(
    wrapped.max_tokens,
    wrapped.max_completion_tokens,
    ctx.maxOutputTokens,
  )
  return normalizeChatBody(wrapped)
}

// -------------------------------------------------------------- headers

/**
 * Headers for a chat request: the plugin's own sign-in replaces anything the
 * agent sent for authentication, and the caller headers are dropped (magpie
 * removes them already; a direct caller might not).
 */
export function chatHeaders(agentInit, cookie, { streaming, clientVersion } = {}) {
  const headers = new Headers()
  const source = agentInit?.headers
  if (source instanceof Headers) {
    for (const [k, v] of source.entries()) headers.set(k, v)
  } else if (Array.isArray(source)) {
    for (const [k, v] of source) headers.set(k, v)
  } else if (source && typeof source === "object") {
    for (const [k, v] of Object.entries(source)) if (v !== undefined && v !== null) headers.set(k, String(v))
  }
  for (const name of [
    "authorization",
    "cookie",
    "x-api-key",
    "x-goog-api-key",
    "api-key",
    "x-magpie-caller-agent",
    "x-magpie-caller-name",
    "x-magpie-caller-via",
    "content-length",
  ]) {
    headers.delete(name)
  }
  headers.set("content-type", "application/json")
  headers.set("accept", streaming ? "text/event-stream" : "application/json")
  headers.set("cookie", cookieHeaderOf(cookie))
  headers.set("authorization", `Bearer ${PROXY_BEARER}`)
  for (const [k, v] of Object.entries(CLIENT_HEADERS)) headers.set(k, v)
  if (clientVersion) headers.set("x-client-version", clientVersion)
  return headers
}

/** Is this a URL the proxy serves? */
export function isChatUrl(input) {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url
  if (!raw) return false
  try {
    const url = new URL(raw)
    if (url.origin !== ORIGIN) return false
    return url.pathname.replace(/\/+$/, "") === CHAT_PATH || url.pathname.replace(/\/+$/, "") === `${LLM_PROXY_PATH}/chat/completions`
  } catch {
    return false
  }
}

export function decodeBody(init) {
  const body = init?.body
  if (typeof body === "string") return { text: body, bytes: false }
  if (body instanceof Uint8Array) return { text: new TextDecoder().decode(body), bytes: true }
  return { text: null, bytes: false }
}

export function readJson(bodyText) {
  if (typeof bodyText !== "string") return null
  try {
    const parsed = JSON.parse(bodyText)
    return parsed && typeof parsed === "object" ? parsed : null
  } catch {
    return null
  }
}