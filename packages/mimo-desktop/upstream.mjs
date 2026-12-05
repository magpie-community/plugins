// Request shape and SSE handling for the domestic MiMo free channel. The
// upstream is stream-only: a non-stream request is answered 415, so a
// client that asks for one is served from the SSE buffered here.
import { UA } from "./session.mjs"

export const SOURCE = "mimocode-cli-free"
// The desktop build the free channel expects business calls to name.
export const APP_VERSION = "26.929.292248"

// Fields the MiMo route does not take; the app strips them before sending.
const DROP = ["service_tier", "metadata", "modalities", "audio", "response_format", "n", "logprobs", "top_logprobs", "logit_bias", "user"]

const MODEL_ALIASES = { "mimo-auto": "mimo-pro" }

export function normalizeBody(text) {
  if (typeof text !== "string") return { body: text, stream: false, model: "" }
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return { body: text, stream: false, model: "" }
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return { body: text, stream: false, model: "" }
  for (const k of DROP) delete json[k]
  if (MODEL_ALIASES[json.model]) json.model = MODEL_ALIASES[json.model]
  const stream = json.stream === true
  json.stream = true
  json.stream_options = { ...(json.stream_options && typeof json.stream_options === "object" ? json.stream_options : {}), include_usage: true }
  return { body: JSON.stringify(json), stream, model: String(json.model ?? "") }
}

export function upstreamHeaders(cookies) {
  return {
    Cookie: cookies,
    "X-Mimo-Source": SOURCE,
    "X-Client-Version": APP_VERSION,
    "User-Agent": UA,
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  }
}

// collectChatCompletion turns the upstream SSE into the standard
// chat.completion a non-streaming client asked for. Usage is the
// upstream's own, from the last chunk that carries it.
export async function collectChatCompletion(res, model) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ""
  let id = ""
  let created = 0
  let seenModel = ""
  let content = ""
  let reasoning = ""
  let finish = ""
  let usage
  const tools = new Map()
  const line = (raw) => {
    const s = raw.trim()
    if (!s.startsWith("data:")) return false
    const data = s.slice(5).trim()
    if (data === "[DONE]") return true
    let v
    try {
      v = JSON.parse(data)
    } catch {
      return false
    }
    if (!id && typeof v.id === "string") id = v.id
    if (!created && Number.isFinite(v.created)) created = v.created
    if (typeof v.model === "string" && v.model) seenModel = v.model
    if (v.usage && typeof v.usage === "object") usage = v.usage
    const choice = v.choices?.[0]
    if (!choice) return false
    if (typeof choice.finish_reason === "string" && choice.finish_reason) finish = choice.finish_reason
    const delta = choice.delta ?? {}
    if (typeof delta.content === "string") content += delta.content
    if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content
    for (const tc of delta.tool_calls ?? []) {
      const i = Number.isInteger(tc.index) ? tc.index : 0
      const cur = tools.get(i) ?? { id: "", type: "function", function: { name: "", arguments: "" } }
      if (typeof tc.id === "string" && tc.id) cur.id = tc.id
      if (typeof tc.type === "string" && tc.type) cur.type = tc.type
      if (typeof tc.function?.name === "string") cur.function.name += tc.function.name
      if (typeof tc.function?.arguments === "string") cur.function.arguments += tc.function.arguments
      tools.set(i, cur)
    }
    return false
  }
  let done = false
  while (!done) {
    const { value, done: end } = await reader.read()
    if (end) break
    buf += decoder.decode(value, { stream: true })
    let at
    while ((at = buf.indexOf("\n")) >= 0) {
      const raw = buf.slice(0, at)
      buf = buf.slice(at + 1)
      if (line(raw)) {
        done = true
        break
      }
    }
  }
  if (!done && buf) line(buf)
  const message = { role: "assistant", content }
  if (reasoning) message.reasoning_content = reasoning
  if (tools.size) message.tool_calls = [...tools.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t)
  const out = {
    id: id || "chatcmpl-" + crypto.randomUUID().replaceAll("-", ""),
    object: "chat.completion",
    created: created || Math.floor(Date.now() / 1000),
    model: seenModel || model,
    choices: [{ index: 0, message, finish_reason: finish || null }],
  }
  if (usage) out.usage = usage
  return Response.json(out)
}
