const OPEN = "<tool_call>", CLOSE = "</tool_call>", JSON_KEY = '{"tool_calls"'
// OpenAI-shape {"tool_calls":[...]} on its own line outside code fences (plugins#1114).
const JSON_AT = /(^|\n)[ \t]*\{\s*"tool_calls"\s*:/g
const EMPTY_FENCE = /```[a-z]*\s*```/gi

const tryJson = (s, fb = null) => { try { return JSON.parse(s) } catch { return fb } }

const partText = (c) => {
  if (c == null) return ""
  if (typeof c === "string") return c
  if (!Array.isArray(c)) return typeof c === "object" ? JSON.stringify(c) : String(c)
  return c.map((p) => {
    if (typeof p === "string") return p
    if (/^(input_)?image(_url)?$/.test(p?.type)) return "[image omitted: only text reaches this model]"
    if (/^(input_)?file$/.test(p?.type)) return "[file omitted: only text reaches this model]"
    return p?.text ?? ""
  }).join("")
}

const toolLine = (t) => {
  const f = t?.function ?? t
  if (!f?.name) return null
  const desc = String(f.description ?? "").trim()
  return `## ${f.name}\n${desc ? desc + "\n" : ""}Arguments (JSON Schema): ${f.parameters ? JSON.stringify(f.parameters) : "{}"}`
}

const choice = (body, names) => {
  const c = body?.tool_choice
  if (c === "none") return { off: true }
  if (c === "required") return { must: true }
  const name = c?.function?.name ?? c?.name
  return name && names.includes(name) ? { must: true, only: name } : {}
}

export const toolsOn = (body) =>
  (Array.isArray(body?.tools) ? body.tools : []).some((t) => toolLine(t)) && !choice(body, []).off

// Gemini web models sometimes confuse client tools with the web app's own capped tools.
const TOOL_LIMIT_CLAIMS = [
  /(工具|函[数數])[^。！？\n]{0,8}(次[数數]|[额額]度|配[额額]|上限|限[额額])[^。！？\n]{0,12}(用[尽盡完]|耗[尽盡]|已?[经經]?[达達]|[为為] ?[`『「]?0|剩[余餘] ?0|只剩 ?0)/,
  /剩[余餘][^。！？\n]{0,12}(工具|函[数數])[^。！？\n]{0,8}([额額]度|次[数數])[^。！？\n]{0,6}0/,
  /(tool|function)[ -]?(calls?|uses?|usage|invocations?)[^.!?\n]{0,40}(limit|quota|budget|allowance)[^.!?\n]{0,30}(reached|exhausted|exceeded|used up|hit|depleted)/i,
  /(exhausted|used up|run out of|ran out of)[^.!?\n]{0,40}(tool|function)[ -]?(calls?|uses?)/i,
  /(maximum|max) (allowed |number of )?(tool|function)[ -]?(calls?|uses?|usage)[^.!?\n]{0,30}(reached|exhausted|exceeded|hit)/i,
  /(no|zero|0) (more |remaining )?(tool|function)[ -]?calls? (left|remaining|available)/i,
  /(reached|hit|exceeded|used up)[^.!?\n]{0,20}(tool|function)[ -]?(calls?|uses?|usage) ?(limit|quota|budget|allowance)/i,
]

export const claimsToolLimit = (text) => TOOL_LIMIT_CLAIMS.some((re) => re.test(String(text ?? "")))
export const hasToolCall = (text) => /<tool_call>|^\s*\{\s*"tool_calls"/m.test(text)
export const stripEmptyFences = (text) => text.replace(EMPTY_FENCE, "")
export const TOOL_LIMIT_CORRECTION =
  "Your last reply said the tool calls were used up or limited. That is wrong: these tools run on the caller's machine and have no limit. Write the next [assistant] turn again, calling the tools the task needs."

export function flatten(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const tools = (Array.isArray(body?.tools) ? body.tools : []).map((t) => ({ line: toolLine(t), name: (t?.function ?? t)?.name })).filter((t) => t.line)
  const ch = choice(body, tools.map((t) => t.name))
  const useTools = tools.length > 0 && !ch.off
  const out = ["You are the language model behind a client application. You cannot run anything yourself and must not use your own tools, web search, files or computer: you only write text."]
  if (useTools) {
    out.push(
      `When an action is needed, reply with one or more blocks of exactly\n${OPEN}{"name": "<tool>", "arguments": {...}}${CLOSE}\nand nothing after them. The caller runs them and sends you the results in the next message. When no action is needed, answer in plain text with no ${OPEN} block.`,
      "These tools run on the caller's machine, not in this chat. No quota, budget or limit on tool calls applies to them in any turn. Never say tool calls are used up, limited or at zero, and never ask the user to reply so you can go on: call the next tool the task needs.",
    )
    if (ch.only) out.push(`You must call the tool ${ch.only} now.`)
    else if (ch.must) out.push("You must call at least one tool now.")
  }
  const sys = messages.filter((m) => m?.role === "system" || m?.role === "developer").map((m) => partText(m.content).trim()).filter(Boolean)
  if (sys.length) out.push("# Instructions from the client\n\n" + sys.join("\n\n"))
  if (useTools) out.push("# Tools\n\n" + tools.map((t) => t.line).join("\n\n"))
  if (body?.response_format?.type === "json_object" || body?.response_format?.type === "json_schema") {
    const schema = body.response_format.json_schema?.schema
    out.push("Answer with one JSON value and nothing else." + (schema ? " It must match this JSON Schema: " + JSON.stringify(schema) : ""))
  }
  const names = new Map(), turns = []
  for (const m of messages) {
    if (!m || m.role === "system" || m.role === "developer") continue
    if (m.role === "user") turns.push("[user]\n" + partText(m.content))
    else if (m.role === "assistant") {
      const parts = [partText(m.content)].filter((t) => t.trim())
      for (const c of m.tool_calls ?? []) {
        const f = c?.function ?? c
        names.set(c.id, f?.name)
        const args = typeof f?.arguments === "string" ? tryJson(f.arguments || "{}", f.arguments) : (f?.arguments ?? {})
        parts.push(OPEN + JSON.stringify({ name: f?.name, arguments: args }) + CLOSE)
      }
      if (parts.length) turns.push("[assistant]\n" + parts.join("\n"))
    } else if (m.role === "tool" || m.role === "function") {
      const n = m.name ?? names.get(m.tool_call_id)
      turns.push(`[tool result${n ? " of " + n : ""}]\n` + partText(m.content))
    }
  }
  return [...out, "# Conversation so far\n\n" + turns.join("\n\n"), "Write the next [assistant] turn now, without the [assistant] label."].join("\n\n")
}

const inCode = (text, at) => (text.slice(0, at).match(/```/g)?.length ?? 0) % 2 === 1
const jsonStarts = (text) => [...text.matchAll(JSON_AT)].map((m) => text.indexOf("{", m.index)).filter((at) => !inCode(text, at))

function jsonEnd(v) {
  let depth = 0, str = false
  for (let k = 0; k < v.length; k++) {
    const c = v[k]
    if (str) { if (c === "\\") k++; else if (c === '"') str = false }
    else if (c === '"') str = true
    else if (c === "{" || c === "[") depth++
    else if ((c === "}" || c === "]") && --depth === 0) return k + 1
  }
  return -1
}

function jsonCalls(v) {
  const list = tryJson(v)?.tool_calls
  if (!Array.isArray(list) || !list.length) return null
  const calls = list.map((e) => {
    const fn = e?.function ?? e, name = String(fn?.name ?? "").trim()
    const args = typeof fn?.arguments === "string" ? tryJson(fn.arguments) : (fn?.arguments ?? {})
    return name && args && typeof args === "object" && !Array.isArray(args) ? { name, arguments: JSON.stringify(args) } : null
  })
  return calls.every(Boolean) ? calls : null
}

export function heldFrom(text) {
  let at = text.indexOf(OPEN)
  const j = jsonStarts(text)[0]
  if (j !== undefined && (at < 0 || j < at)) at = text.lastIndexOf("\n", j) + 1
  if (at >= 0) return at
  const nl = text.lastIndexOf("\n")
  const bare = text.slice(nl + 1).replace(/\s+/g, "")
  if (bare && JSON_KEY.startsWith(bare) && !inCode(text, nl + 1)) return nl + 1
  for (let n = Math.min(OPEN.length - 1, text.length); n > 0; n--) if (OPEN.startsWith(text.slice(-n))) return text.length - n
  return text.length
}

function parseCall(raw) {
  let v = tryJson(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim())
  if (Array.isArray(v)) v = v[0]
  const name = v?.name ?? v?.function?.name ?? v?.tool
  if (typeof name !== "string" || !name) return null
  const rawArgs = v.arguments ?? v.parameters ?? v.input ?? v.args ?? v.function?.arguments ?? {}
  const args = typeof rawArgs === "string" ? tryJson(rawArgs, rawArgs) : rawArgs
  return { name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) }
}

export function parse(text, newId = () => "call_" + Math.random().toString(36).slice(2, 14)) {
  const calls = [], lifted = []
  let rest = "", i = 0
  while (i < text.length) {
    const at = text.indexOf(OPEN, i)
    if (at < 0) { rest += text.slice(i); break }
    rest += text.slice(i, at)
    const end = text.indexOf(CLOSE, at + OPEN.length)
    const call = parseCall(text.slice(at + OPEN.length, end < 0 ? text.length : end))
    if (call) calls.push({ id: newId(), type: "function", function: call })
    else rest += text.slice(at, end < 0 ? text.length : end + CLOSE.length)
    i = end < 0 ? text.length : end + CLOSE.length
  }
  for (const at of jsonStarts(rest).reverse()) {
    const end = jsonEnd(rest.slice(at))
    const got = end < 0 ? null : jsonCalls(rest.slice(at, at + end))
    if (!got) continue
    lifted.unshift(...got)
    rest = rest.slice(0, at) + rest.slice(at + end)
  }
  for (const c of lifted) calls.push({ id: newId(), type: "function", function: c })
  return { text: calls.length ? stripEmptyFences(rest).trim() : rest, calls, raw: rest }
}
