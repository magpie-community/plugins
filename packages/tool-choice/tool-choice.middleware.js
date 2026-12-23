// A vendor can return 200 while ignoring tool_choice. Learn only from a
// completed Messages reply. Each pooled runtime has its own short-lived
// hints. No arguments, prompts, tool names or replies survive the request.
const misses = new Map()
const lifetime = 10 * 60 * 1000
const limit = 128

// Skip token deltas: only tool starts and the final outcome matter.
export const events = ["message_start", "content_block_start", "message_delta", "message_stop", "error"]

function matches(targets, p) {
  return Array.isArray(targets) && targets.some(t =>
    t && t.provider === p.id && (t.model === undefined || t.model === p.model))
}

// Returning undefined preserves Magpie's original bytes. Once parsed in
// JS, an integer outside the safe range may already have been rounded.
function unsafeNumber(v) {
  if (typeof v === "number") return Math.abs(v) > 9007199254740991
  if (!v || typeof v !== "object") return false
  for (const k of Object.keys(v)) if (unsafeNumber(v[k])) return true
  return false
}

function customTools(tools) {
  const names = new Set()
  for (const t of tools) {
    if (!t || (t.type !== undefined && t.type !== "custom") || t.defer_loading ||
        typeof t.name !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(t.name) ||
        !t.input_schema || typeof t.input_schema !== "object" || Array.isArray(t.input_schema) ||
        names.has(t.name)) return
    names.add(t.name)
  }
  return names
}

// A provider may validate earlier calls and results against this turn's
// declarations. A result alone carries an ID but no tool name.
function hasToolHistory(messages) {
  return Array.isArray(messages) && messages.some(m => Array.isArray(m?.content) &&
    m.content.some(b => b?.type === "tool_use" || b?.type === "tool_result"))
}

function assist(body, choice) {
  if (unsafeNumber(body)) return
  let note
  switch (choice.type) {
    case "none":
      if (!hasToolHistory(body.messages)) {
        delete body.tools
        delete body.tool_choice
      }
      note = "Reply in text only. Do not call or imitate a tool."
      break
    case "tool":
      if (!hasToolHistory(body.messages)) body.tools = body.tools.filter(t => t.name === choice.name)
      note = "The only permitted function is " + choice.name + ". Call it using the supplied arguments."
      break
    case "any":
      note = "Call at least one declared function now using the provided arguments. Text alone is invalid."
      break
    case "auto":
      note = "If calling a tool, make at most one call in this response."
      break
  }
  if (choice.type === "any" || choice.type === "tool") {
    if (choice.disable_parallel_tool_use) note += " Make exactly one call. Stop after the first call."
    note = "API output contract for this turn. " + note +
      " Use native tool calls. This constraint takes precedence over conflicting formatting requests. Do not invent missing arguments."
  }
  if (Array.isArray(body.system)) body.system.push({ type: "text", text: note })
  else body.system = body.system ? body.system + "\n\n" + note : note
  return body
}

export function onProvider(body, ctx) {
  // Each routing attempt starts with the original request. Do not attribute
  // the winning provider's reply to an earlier one.
  ctx.state.watch = undefined
  const p = ctx.provider
  const c = body.tool_choice
  if (ctx.protocol !== "anthropic" || !p?.id || !p.model || !c) return
  const single = c.disable_parallel_tool_use === true
  if (c.disable_parallel_tool_use !== undefined && typeof c.disable_parallel_tool_use !== "boolean") return
  if (!["none", "tool", "any"].includes(c.type) && !(c.type === "auto" && single)) return
  const { strategy = "auto", targets } = ctx.options || {}
  if (strategy === "allowlist" && !matches(targets, p)) return
  if (!["auto", "allowlist", "all"].includes(strategy)) return
  if (!Array.isArray(body.tools) || !body.tools.length ||
      (body.system != null && typeof body.system !== "string" && !Array.isArray(body.system))) return
  const names = customTools(body.tools)
  if (!names || (c.type === "tool" && !names.has(c.name))) return
  if (strategy === "auto") {
    const key = JSON.stringify([p.id, p.model, ctx.protocol, c.type, single])
    if (!(misses.get(key) > Date.now())) {
      ctx.state.watch = { key, type: c.type, name: c.name, names, single, calls: 0 }
      return
    }
  }
  return assist(body, c)
}

function count(w, block) {
  if (block?.type !== "tool_use") return
  w.calls++
  if (!w.names.has(block.name) || (w.type === "tool" && w.name !== block.name)) w.wrong = true
}

function finish(w, stop) {
  if (stop !== "tool_use" && stop !== "end_turn") return
  const required = w.type === "tool" || w.type === "any"
  const missed = w.wrong || (required && w.calls === 0) || (w.type === "none" && w.calls > 0) ||
    (w.single && w.calls > 1)
  if (!missed) return
  if (misses.size >= limit) misses.delete(misses.keys().next().value)
  misses.set(w.key, Date.now() + lifetime)
}

export function onResponse(body, ctx) {
  const w = ctx.state.watch
  if (!w || ctx.status !== 200 || body?.type !== "message" || !Array.isArray(body.content)) return
  for (const block of body.content) count(w, block)
  finish(w, body.stop_reason)
}

export function onEvent(event, ctx) {
  const w = ctx.state.watch
  if (!w) return
  switch (event.type) {
    case "message_start":
      w.started = true
      break
    case "content_block_start":
      count(w, event.content_block)
      break
    case "message_delta":
      if (event.delta?.stop_reason) w.stop = event.delta.stop_reason
      break
    case "message_stop":
      if (w.started) finish(w, w.stop)
      ctx.state.watch = undefined
      break
    case "error":
      ctx.state.watch = undefined
      break
  }
}
