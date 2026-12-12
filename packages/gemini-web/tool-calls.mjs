export const OPEN = "<tool_call>"
export const CLOSE = "</tool_call>"

// toolLimitClaims are a reply saying its tool calls are used up, limited
// or at zero, in the words 4 Neon used for it (Simplified and Traditional,
// 调用 or 呼叫) and in English. No limit applies to the client's tools:
// such a reply is the model taking them for the web app's own.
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

// plugins#1114 (qoder's #1113): a reply may write its calls as one JSON
// object in OpenAI's own wire shape, {"tool_calls":[{"name","arguments"}]}.
// It is told apart from text by where it starts: a line of its own whose
// object opens with the "tool_calls" key, outside code.
const JSON_KEY = '{"tool_calls"'
const JSON_AT = /(^|\n)[ \t]*\{\s*"tool_calls"\s*:/g

// inCode says whether at is inside a ``` fence
const inCode = (text, at) => (text.slice(0, at).match(/```/g)?.length ?? 0) % 2 === 1

// jsonStarts are where each such object's "{" is, outside code
function jsonStarts(text) {
  const out = []
  for (const m of text.matchAll(JSON_AT)) {
    const at = text.indexOf("{", m.index)
    if (!inCode(text, at)) out.push(at)
  }
  return out
}

// jsonEnd is where the JSON value at the start of v ends, -1 while it is
// not whole yet
function jsonEnd(v) {
  let depth = 0
  let str = false
  for (let k = 0; k < v.length; k++) {
    const c = v[k]
    if (str) {
      if (c === "\\") k++
      else if (c === '"') str = false
    } else if (c === '"') str = true
    else if (c === "{" || c === "[") depth++
    else if (c === "}" || c === "]") {
      if (--depth === 0) return k + 1
    }
  }
  return -1
}

// jsonCalls reads a whole {"tool_calls": [...]} object as its calls, or
// null when it isn't one the plugin can read whole (it stays text)
function jsonCalls(v) {
  let f
  try { f = JSON.parse(v) } catch { return null }
  const list = f?.tool_calls
  if (!Array.isArray(list) || !list.length) return null
  const calls = []
  for (const e of list) {
    const fn = e?.function ?? e
    let args = fn?.arguments ?? {}
    if (typeof args === "string") {
      try { args = JSON.parse(args) } catch { return null }
    }
    const name = String(fn?.name ?? "").trim()
    if (!name || !args || typeof args !== "object" || Array.isArray(args)) return null
    calls.push({ name, arguments: JSON.stringify(args) })
  }
  return calls
}

// heldFrom is where text stops being safe to show while it streams: the
// first <tool_call> or {"tool_calls" line, or a tail that could be the
// start of one.
export function heldFrom(text) {
  let at = text.indexOf(OPEN)
  const j = jsonStarts(text)[0]
  if (j !== undefined && (at < 0 || j < at)) at = text.lastIndexOf("\n", j) + 1
  if (at >= 0) return at
  const nl = text.lastIndexOf("\n")
  const line = text.slice(nl + 1)
  const bare = line.replace(/\s+/g, "")
  if (bare && JSON_KEY.startsWith(bare) && !inCode(text, nl + 1)) return nl + 1
  for (let n = Math.min(OPEN.length - 1, text.length); n > 0; n--) if (OPEN.startsWith(text.slice(-n))) return text.length - n
  return text.length
}

function parseCall(raw) {
  let s = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim()
  let v
  try { v = JSON.parse(s) } catch { return null }
  if (Array.isArray(v)) v = v[0]
  const name = v?.name ?? v?.function?.name ?? v?.tool
  if (typeof name !== "string" || !name) return null
  let args = v.arguments ?? v.parameters ?? v.input ?? v.args ?? v.function?.arguments ?? {}
  if (typeof args === "string") {
    try { args = JSON.parse(args) } catch {}
  }
  return { name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) }
}

// parse splits a finished reply into its text and tool calls. A block that
// isn't a call it can read stays in the text, so nothing the model wrote is
// lost. An unclosed last block is read to the end.
export function parse(text, newId = () => "call_" + Math.random().toString(36).slice(2, 14)) {
  const calls = []
  const lifted = []
  let rest = ""
  let i = 0
  while (i < text.length) {
    const at = text.indexOf(OPEN, i)
    if (at < 0) { rest += text.slice(i); break }
    rest += text.slice(i, at)
    const end = text.indexOf(CLOSE, at + OPEN.length)
    const raw = text.slice(at + OPEN.length, end < 0 ? text.length : end)
    const call = parseCall(raw)
    if (call) calls.push({ id: newId(), type: "function", function: call })
    else rest += text.slice(at, end < 0 ? text.length : end + CLOSE.length)
    i = end < 0 ? text.length : end + CLOSE.length
  }
  // a whole {"tool_calls":[…]} object on a line of its own is its calls
  for (const at of jsonStarts(rest).reverse()) {
    const end = jsonEnd(rest.slice(at))
    const got = end < 0 ? null : jsonCalls(rest.slice(at, at + end))
    if (!got) continue
    lifted.unshift(...got)
    rest = rest.slice(0, at) + rest.slice(at + end)
  }
  for (const c of lifted) calls.push({ id: newId(), type: "function", function: c })
  // fences left empty around a call (```xml … ```) are not text
  const cleaned = calls.length ? rest.replace(/```[a-z]*\s*```/gi, "") : rest
  return { text: calls.length ? cleaned.trim() : rest, calls, raw: rest }
}
