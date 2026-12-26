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
export const hasToolCall = (text) => /<\|?[^<>\s]*(?:tool|function)[^<>\s]*>|^\s*\{\s*"(?:tool_calls|tool_uses)"/im.test(text)
export const stripEmptyFences = (text) => text.replace(/```[a-z]*\s*```/gi, "")

// plugins#1114 / #2789 (sibling of catpaw 0.2.10): a reply may write its calls
// as <tool_call>…</tool_call> (or a model's own call tag) or as one bare JSON
// object {"tool_calls":[…]} on a line of its own outside code fences.
const JSON_KEYS = ['{"tool_calls"', '{"tool_uses"']
const JSON_AT = /(^|\n)[ \t]*\{\s*"(?:tool_calls|tool_uses)"\s*:/g
const CALL_TAG = /^<\|?\/?[^<>\s]{0,48}>/
const isCallTag = (tag) => /tool|function/i.test(tag)
const isClosingCallTag = (tag) => /^<(?:\/[^<>\s]{1,48}|\|[^<>\s]{0,40}end[^<>\s]{0,8})>$/i.test(tag)
const TAIL_JUNK = /^(?:\s|<[^<>\s]{0,48}>|<[^<>\s]{0,48}$|[^<>\s\]}`]{1,48}>|[\]}]|```)*$/
const CALL_HEAD = /^\s*\{\s*"(?:name|tool)"\s*:\s*"|^\s*\{\s*"function"\s*:\s*\{/
const MAX_BRACKET_FIXES = 6

export const CUT_SHORT = "the model's tool call, written as text, was cut short; it is not sent on as the answer"
export const UNREADABLE = "the model's tool call, written as text, can't be read; it is not sent on as the answer"

export function brokenCallError(broken, prefix = "Gemini 网页版") {
  const cut = broken === "cut"
  return Object.assign(new Error(`${prefix}: ${cut ? CUT_SHORT : UNREADABLE}`), {
    status: 502,
    code: cut ? "tool_call_cut_short" : "tool_call_unreadable",
  })
}

export function brokenToolRetryMessage(toolChoice, tools) {
  const named = toolChoice?.function?.name ?? toolChoice?.name
  const name = named || "ToolName"
  const names = named
    ? [named]
    : (Array.isArray(tools) ? tools.map((t) => (t?.function ?? t)?.name).filter(Boolean) : [])
  return [
    "Your previous reply's tool call was not valid JSON, so it could not be run.",
    ...(names.length ? [`Call only declared tools (${names.join(", ")}).`] : []),
    `Write the call again as ONLY ${OPEN}{"name":"${name}","arguments":{"arg":"value"}}${CLOSE}: every bracket closed once, backslashes escaped, no extra tags, no explanation.`,
  ].join("\n")
}

// inCode says whether at is inside a ``` fence
const inCode = (text, at) => (text.slice(0, at).match(/```/g)?.length ?? 0) % 2 === 1
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v)
const toolNameOf = (t) => (t?.function ?? t)?.name ?? ""
const toolParamsOf = (t) => (t?.function ?? t)?.parameters
// a name without its separators. Letters of every script stay, so 读取2 and
// 写入2 are two names; one with no a-z or digit in it (读取) has no such form
// ("") and is matched only exactly
const compactName = (s) => {
  const l = String(s).toLowerCase()
  return /[a-z0-9]/.test(l) ? l.replace(/[^\p{L}\p{M}\p{N}]/gu, "") : ""
}

function resolveToolName(rawName, tools) {
  const wanted = String(rawName ?? "").trim()
  if (!wanted) return null
  if (!Array.isArray(tools) || !tools.length) return wanted
  const lower = wanted.toLowerCase()
  const declared = tools.map(toolNameOf).filter(Boolean)
  const exact = declared.find((n) => n.toLowerCase() === lower)
  if (exact) return exact
  const key = compactName(lower)
  const same = key ? declared.filter((n) => compactName(n) === key) : []
  if (same.length === 1) return same[0]
  return null
}

function hasRequiredArgs(name, args, tools) {
  if (!Array.isArray(tools) || !tools.length) return true
  const req = toolParamsOf(tools.find((t) => toolNameOf(t) === name))?.required
  if (!Array.isArray(req) || !req.length) return true
  return req.every((k) => Object.hasOwn(args, k) && args[k] !== undefined)
}

function allowedByChoice(name, toolChoice) {
  const want = toolChoice?.function?.name ?? toolChoice?.name
  return !want || want === name
}

function payloadStart(text) {
  let s = String(text ?? "").trim()
  const fence = s.match(/^```(?:json)?[ \t]*\n?/i)
  if (fence) s = s.slice(fence[0].length).trimStart()
  let tagged = false
  for (let tag; (tag = s.match(CALL_TAG)) && isCallTag(tag[0]); tagged = true) s = s.slice(tag[0].length).trimStart()
  return { s, tagged }
}

function parseJsonStrict(s) {
  try { return JSON.parse(s) } catch { return null }
}

// repairJson mends bounded slips in a text-form tool call (plugins#2789,
// catpaw 0.2.10): at most MAX_BRACKET_FIXES bracket fixes, invalid JSON
// backslash escapes kept as literal backslashes, raw control chars inside
// strings escaped, and trailing closing-tag fragments / stray brackets dropped.
// Never closes a reply cut inside a string, after a key/colon/comma, or inside
// a call's arguments.
export function repairJson(text, dropStray = true) {
  const { s, tagged } = payloadStart(text)
  if (tagged && s === "") return { cut: true }
  if (s[0] !== "{" && s[0] !== "[") return null
  let out = ""
  const stack = []
  let inString = false
  let fixes = 0
  let i = 0
  let closed = false
  for (; i < s.length; i++) {
    const ch = s[i]
    if (inString) {
      if (ch === "\\") {
        const n = s[i + 1]
        if (n === undefined) return { cut: true }
        if ('"\\/bfnrt'.includes(n)) {
          out += ch + n
          i++
        } else if (n === "u" && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
          out += s.slice(i, i + 6)
          i += 5
        } else out += "\\\\"
        continue
      }
      if (ch === '"') inString = false
      else if (ch < " ") {
        out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`
        continue
      }
      out += ch
      continue
    }
    if (ch === '"') {
      if (stack.at(-1) === "]" && CALL_HEAD.test(s.slice(i + 1, i + 160))) {
        if (++fixes > MAX_BRACKET_FIXES) return null
        continue
      }
      inString = true
      out += ch
      continue
    }
    if (ch === "{" && stack.at(-1) === "}" && /,\s*$/.test(out) && CALL_HEAD.test(s.slice(i, i + 160)) && stack.includes("]")) {
      while (stack.at(-1) === "}") {
        if (++fixes > MAX_BRACKET_FIXES) return null
        out = out.replace(/,\s*$/, "") + stack.pop() + ","
      }
    }
    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]")
      out += ch
      continue
    }
    if (ch === "}" || ch === "]") {
      if (stack.at(-1) !== ch) {
        if (++fixes > MAX_BRACKET_FIXES) return null
        const under = stack.lastIndexOf(ch)
        if (dropStray || under === -1) continue
        while (stack.length > under + 1) out += stack.pop()
      }
      stack.pop()
      out += ch
      if (!stack.length) {
        closed = true
        break
      }
      continue
    }
    if ((ch === "<" || ch === "`") && TAIL_JUNK.test(s.slice(i))) break
    out += ch
  }
  if (inString) return { cut: true }
  if (closed) {
    if (!TAIL_JUNK.test(s.slice(i + 1))) return null
    const value = parseJsonStrict(out)
    return value == null ? null : { value, closed: false }
  }
  const callDepth = /^\[\s*\{\s*"(?:tool_calls|tool_uses)"/.test(s) ? 4 : s[0] === "[" ? 2 : /^\{\s*"(?:tool_calls|tool_uses)"/.test(s) ? 3 : 1
  if (!/(?:["}\]\d]|true|false|null)\s*$/.test(out) || stack.length > callDepth || fixes + stack.length > MAX_BRACKET_FIXES) return { cut: true }
  const value = parseJsonStrict(out + stack.reverse().join(""))
  return value == null ? { cut: true } : { value, closed: true }
}

function extractCalls(parsed, { tools, toolChoice, repaired = false, allowBare = true } = {}) {
  if (!parsed || typeof parsed !== "object") return null
  if (Array.isArray(parsed) && parsed.length === 1 && isObject(parsed[0]) && !parsed[0].name && (Array.isArray(parsed[0].tool_calls) || Array.isArray(parsed[0].tool_uses))) {
    parsed = parsed[0]
  }
  let items = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.tool_calls)
      ? parsed.tool_calls
      : Array.isArray(parsed.tool_uses)
        ? parsed.tool_uses
        : null
  if (!items && allowBare && !Array.isArray(parsed)) {
    const fn = parsed.function?.name ? parsed.function : parsed
    if (fn?.name || fn?.tool) items = [parsed]
  }
  if (!Array.isArray(items) || !items.length) return null
  const out = []
  for (const e of items) {
    const fn = isObject(e?.function) ? e.function : e
    const rawName = fn?.name ?? fn?.tool ?? e?.name ?? e?.tool
    if (typeof rawName !== "string" || !rawName.trim()) return null
    const name = repaired ? resolveToolName(rawName, tools) : rawName.trim()
    if (!name || (repaired && !allowedByChoice(name, toolChoice))) return null
    const given = fn?.arguments ?? fn?.parameters ?? fn?.input ?? fn?.args ?? e?.arguments ?? e?.parameters ?? e?.input ?? e?.args
    let args = given
    if (typeof args === "string") {
      args = parseJsonStrict(args)
      if (!isObject(args)) {
        if (repaired || !allowBare) return null
        args = given
      }
    }
    if (repaired) {
      if (!isObject(args) || !hasRequiredArgs(name, args, tools)) return null
    } else if (!allowBare) {
      if (given === undefined) args = {}
      if (!isObject(args)) return null
    } else if (args === undefined) {
      args = {}
    }
    out.push({ name, arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}) })
  }
  return out
}

function readBlock(raw, { tools, toolChoice, allowBare = true } = {}) {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim()
  const strict = parseJsonStrict(trimmed)
  if (strict != null) {
    const calls = extractCalls(strict, { tools, toolChoice, repaired: false, allowBare })
    if (calls) return { calls, broken: null }
  }
  let cut = false
  const hasTools = Array.isArray(tools) && tools.length > 0
  for (const dropStray of [true, false]) {
    const mended = repairJson(raw, dropStray)
    if (!mended) continue
    if (mended.cut || mended.closed) cut = true
    if (!mended.value) continue
    // Without declared tools to confirm completeness, never synthesize missing
    // closing brackets at EOF (keeps truncated bare JSON from misfiring).
    if (mended.closed && !hasTools) continue
    const calls = extractCalls(mended.value, { tools, toolChoice, repaired: true, allowBare })
    if (calls) return { calls, broken: null }
  }
  return { calls: null, broken: cut ? "cut" : "unreadable" }
}

// jsonStarts are where each bare {"tool_calls": / {"tool_uses": object opens, outside code
function* jsonStarts(text) {
  for (const m of text.matchAll(JSON_AT)) {
    const at = text.indexOf("{", m.index)
    if (!inCode(text, at)) yield at
  }
}

// jsonEnd is where the JSON value at the start of v ends, -1 while not whole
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

// consumeTail advances past stray closing brackets / call-tag fragments on the
// same line (or spanning only tail-junk to EOF) after a bare JSON call block.
function consumeTail(tail, end) {
  const after = tail.slice(end)
  if (TAIL_JUNK.test(after)) return tail.length
  const nl = after.indexOf("\n")
  const lineRest = nl < 0 ? after : after.slice(0, nl)
  if (TAIL_JUNK.test(lineRest)) return end + lineRest.length
  return end
}

// findTagBlocks locates <tool_call>…</tool_call> (and sibling call tags like
// <function_call>, <longcat_tool_call>) outside fenced code blocks.
function findTagBlocks(text) {
  const blocks = []
  let i = 0
  while (i < text.length) {
    const lt = text.indexOf("<", i)
    if (lt < 0) break
    const m = text.slice(lt, lt + 64).match(CALL_TAG)
    if (!m || !isCallTag(m[0]) || isClosingCallTag(m[0]) || inCode(text, lt)) {
      i = lt + 1
      continue
    }
    const openTag = m[0]
    const bodyStart = lt + openTag.length
    let endIdx = text.length
    let bodyEnd = text.length
    if (openTag === OPEN) {
      const c = text.indexOf(CLOSE, bodyStart)
      if (c >= 0) {
        bodyEnd = c
        endIdx = c + CLOSE.length
      }
    } else {
      const tagName = openTag.replace(/^<\|?/, "").replace(/\|?>$/, "")
      const closeRe = new RegExp(`<(?:/${tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|\\|[^<>\\s]{0,40}end[^<>\\s]{0,8})>`, "i")
      const cm = closeRe.exec(text.slice(bodyStart))
      if (cm) {
        bodyEnd = bodyStart + cm.index
        endIdx = bodyEnd + cm[0].length
      }
    }
    // Consume any immediately trailing stray closing brackets on the same line
    endIdx = lt + consumeTail(text.slice(lt), endIdx - lt)
    blocks.push({ start: lt, end: endIdx, raw: text.slice(bodyStart, bodyEnd) })
    i = endIdx
  }
  return blocks
}

// heldFrom is where text stops being safe to show while it streams: the
// first call tag or {"tool_calls" line, or a tail that could start one.
export function heldFrom(text) {
  let at = -1
  for (let i = 0; i < text.length; ) {
    const lt = text.indexOf("<", i)
    if (lt < 0) break
    const m = text.slice(lt, lt + 64).match(CALL_TAG)
    if (m && isCallTag(m[0]) && !isClosingCallTag(m[0]) && !inCode(text, lt)) { at = lt; break }
    i = lt + 1
  }
  const [j] = jsonStarts(at < 0 ? text : text.slice(0, at))
  if (j !== undefined) return text.lastIndexOf("\n", j) + 1
  if (at >= 0) return at
  const lineStart = text.lastIndexOf("\n") + 1
  const bare = text.slice(lineStart).replace(/\s+/g, "")
  if (bare && JSON_KEYS.some((k) => k.startsWith(bare)) && !inCode(text, lineStart)) return lineStart
  for (let n = Math.min(OPEN.length - 1, text.length); n > 0; n--) if (OPEN.startsWith(text.slice(-n))) return text.length - n
  return text.length
}

// parse splits a finished reply into its text and tool calls. Calls written
// almost right are mended within bounds; when a reply meant as a call still
// cannot be read, broken reports "cut" or "unreadable" so the caller can
// retry once or end with the plugin contract error instead of leaking text.
export function parse(text, newId = () => "call_" + Math.random().toString(36).slice(2, 14), opts = {}) {
  const { tools, toolChoice } = opts ?? {}
  const found = []
  const lifted = []
  let broken = null
  const noteBroken = (b) => {
    if (!b) return
    if (broken !== "cut") broken = b
  }

  const tagBlocks = findTagBlocks(text)
  let rest = ""
  let cursor = 0
  for (const blk of tagBlocks) {
    rest += text.slice(cursor, blk.start)
    const got = readBlock(blk.raw, { tools, toolChoice, allowBare: true })
    if (got.calls) found.push(...got.calls)
    else {
      noteBroken(got.broken)
      rest += text.slice(blk.start, blk.end)
    }
    cursor = blk.end
  }
  rest += text.slice(cursor)

  // Bare {"tool_calls":[…]} / {"tool_uses":[…]} objects on their own line
  for (const at of [...jsonStarts(rest)].reverse()) {
    const tail = rest.slice(at)
    const end = jsonEnd(tail)
    let calls = null
    let stop = end
    if (end >= 0) {
      const strict = parseJsonStrict(tail.slice(0, end))
      if (strict != null) {
        const nextStop = consumeTail(tail, end)
        const hadJunk = tail.slice(end, nextStop).trim().length > 0
        const direct = extractCalls(strict, { tools, toolChoice, repaired: hadJunk, allowBare: false })
        if (direct) {
          calls = direct
          stop = nextStop
        }
      }
    }
    if (!calls) {
      // Slice through either the next double-newline (if non-junk prose follows)
      // or the rest of tail, then try bounded repair.
      const got = readBlock(tail, { tools, toolChoice, allowBare: false })
      if (got.calls) {
        calls = got.calls
        stop = tail.length
      } else {
        // Only mark broken if the payload actually looks like a tool_calls/tool_uses
        // block meant as a call (not an empty {"tool_calls":[]} or prose example).
        const strict = end >= 0 ? parseJsonStrict(tail.slice(0, end)) : null
        const emptyList = strict && Array.isArray(strict.tool_calls ?? strict.tool_uses) && (strict.tool_calls ?? strict.tool_uses).length === 0
        if (!emptyList) noteBroken(got.broken)
        continue
      }
    }
    lifted.unshift(...calls)
    rest = rest.slice(0, at) + tail.slice(stop)
  }

  const calls = found.concat(lifted).map((fn) => ({ id: newId(), type: "function", function: fn }))
  return {
    text: calls.length ? stripEmptyFences(rest).trim() : rest,
    calls,
    raw: rest,
    broken: calls.length ? null : broken,
  }
}
