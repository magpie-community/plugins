// A request's history, sent smaller: a run of blank lines folded, a system
// prompt repeated word for word dropped, a past tool result longer than
// maxToolLength cut at a word boundary, and a message repeated right after
// itself dropped. Derived from OmniRoute's lite engine, as magpie gateway
// middleware.
//
//   {"maxToolLength": 2000}          (the default)
//   {"compressToolResults": false}   leave every tool result whole
//   {"preserveSystemPrompt": true}   keep system messages out of all steps
//   {"truncationMode": "head"}       "head" (default) or "head-tail"
//   {"preserveToolErrors": false}    leave error tool results whole when true
//   {"foldContentBlocks": false}     also fold text blocks inside content arrays
//   {"trimDeveloper": false}         treat role "developer" as a system role
//   {"trimAnthropicSystem": false}   fold/dedupe Anthropic top-level body.system
//   {"trimResponses": false}         also trim OpenAI Responses body.input
//   {"trimGemini": false}            also trim Gemini body.contents
//   {"codeAware": true}              leave fenced code blocks verbatim
//   {"keepHardBreaks": true}         keep two trailing spaces as a Markdown hard break
//
// By default only body.messages is read (Chat / Anthropic); Responses and
// Gemini requests pass unchanged unless opted in.
//
// The turn being sent now — every item after the last assistant/model turn —
// is left alone by all steps. It is the history the model has not read yet,
// and a patch, a Markdown hard break or a trailing tab in it means something.
//
// 移植自 OmniRoute 的 lite 引擎（open-sse/services/compression/lite.ts），
// 四步的顺序、阈值与边界回退逐条对应；扩展与刻意差异见 PROVENANCE.json。

const DEFAULT_MAX_TOOL_LENGTH = 2000
const MIN_MAX_TOOL_LENGTH = 256
const MAX_MAX_TOOL_LENGTH = 1000000
const TOOL_TRUNCATION_LOOKBACK = 80
const HEAD_RATIO = 0.65
const TRUNCATION_SUFFIX = "\n...[truncated]"

export function onRequest(body, ctx) {
  if (!body || typeof body !== "object") return
  const opts = resolveOptions((ctx && ctx.options) || {})

  if (Array.isArray(body.messages)) {
    return trimMessagesRequest(body, opts)
  }
  if (opts.trimResponses && Array.isArray(body.input)) {
    return trimResponsesRequest(body, opts)
  }
  if (opts.trimGemini && Array.isArray(body.contents)) {
    return trimGeminiRequest(body, opts)
  }
}

function resolveOptions(o) {
  return {
    maxToolLength: resolveMaxToolLength(o.maxToolLength),
    compressToolResults: o.compressToolResults !== false,
    preserveSystemPrompt: o.preserveSystemPrompt === true,
    truncationMode: o.truncationMode === "head-tail" ? "head-tail" : "head",
    preserveToolErrors: o.preserveToolErrors === true,
    foldContentBlocks: o.foldContentBlocks === true,
    trimDeveloper: o.trimDeveloper === true,
    trimAnthropicSystem: o.trimAnthropicSystem === true,
    trimResponses: o.trimResponses === true,
    trimGemini: o.trimGemini === true,
    codeAware: o.codeAware !== false,
    keepHardBreaks: o.keepHardBreaks !== false,
  }
}

function resolveMaxToolLength(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_TOOL_LENGTH
  const n = Math.floor(value)
  if (n < MIN_MAX_TOOL_LENGTH || n > MAX_MAX_TOOL_LENGTH) return DEFAULT_MAX_TOOL_LENGTH
  return n
}

// The turn being sent starts after the last model item: findLastIndex, written
// out. A history with no model item has no past at all — every item in it is
// the turn being sent, and none of the steps touch it.
function turnStart(items, isModelItem) {
  for (let i = items.length - 1; i >= 0; i--) {
    if (isModelItem(items[i])) return i + 1
  }
  return 0
}

function isSystemRole(role, trimDeveloper) {
  return role === "system" || (trimDeveloper && role === "developer")
}

// ---------------------------------------------------------------------------
// 1. whitespace: a run of three or more newlines becomes one blank line, and
//    trailing spaces and tabs on a line go. Words are untouched.
// ---------------------------------------------------------------------------

// Trailing spaces and tabs go before every line end that /[ \t]+$/gm sees:
// \n, \r, U+2028, U+2029 and the end of the text. One pass, so a long run of
// spaces costs its length, not its square.
function trimLineEnds(text, keepHardBreaks = false) {
  let out = "", start = 0
  for (let i = 0; i <= text.length; i++) {
    const c = i < text.length ? text.charCodeAt(i) : -1
    if (c === -1 || c === 10 || c === 13 || c === 0x2028 || c === 0x2029) {
      let end = i
      while (end > start && (text.charCodeAt(end - 1) === 32 || text.charCodeAt(end - 1) === 9)) end--
      out += text.slice(start, end)
      if (keepHardBreaks && end > start) {
        let spaces = 0
        while (i - spaces > end && text.charCodeAt(i - 1 - spaces) === 32) spaces++
        if (spaces >= 2) out += "  "
      }
      if (c !== -1) out += text[i]
      start = i + 1
    }
  }
  return out
}

function fenceOpen(line) {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!m) return null
  const ch = m[1][0]
  if (ch === "`" && m[2].includes("`")) return null
  return { ch, len: m[1].length }
}

function fenceClose(line, fence) {
  let i = 0
  while (i < line.length && i < 3 && line.charCodeAt(i) === 32) i++
  let run = 0
  while (i + run < line.length && line[i + run] === fence.ch) run++
  if (run < fence.len) return false
  for (let j = i + run; j < line.length; j++) {
    const c = line.charCodeAt(j)
    if (c !== 32 && c !== 9) return false
  }
  return true
}

function foldOutside(segment, keepHardBreaks) {
  return segment ? trimLineEnds(segment.replace(/\n{3,}/g, "\n\n"), keepHardBreaks) : ""
}

function foldText(text, opts) {
  const codeAware = !opts || opts.codeAware !== false
  const keepHardBreaks = !opts || opts.keepHardBreaks !== false
  if (!codeAware) return foldOutside(text, keepHardBreaks)

  let out = "", outside = "", inside = "", fence = null
  for (let i = 0; i < text.length; ) {
    let eol = i
    while (eol < text.length) {
      const c = text.charCodeAt(eol)
      if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) break
      eol++
    }
    let next = eol
    if (eol < text.length) {
      next = text.charCodeAt(eol) === 13 && text.charCodeAt(eol + 1) === 10 ? eol + 2 : eol + 1
    }
    const line = text.slice(i, eol)
    const nl = text.slice(eol, next)
    if (fence) {
      if (fenceClose(line, fence)) {
        out += inside + line
        inside = ""
        fence = null
        outside = nl
      } else {
        inside += line + nl
      }
    } else {
      const opened = fenceOpen(line)
      if (opened) {
        out += foldOutside(outside, keepHardBreaks)
        outside = ""
        inside = line + nl
        fence = opened
      } else {
        outside += line + nl
      }
    }
    i = next
  }
  if (fence) out += inside
  else out += foldOutside(outside, keepHardBreaks)
  return out
}

function foldTextArray(blocks, blockPredicate, opts) {
  let changed = false
  const out = blocks.map((block) => {
    if (!blockPredicate(block)) return block
    const folded = foldText(block.text, opts)
    if (folded === block.text) return block
    changed = true
    return { ...block, text: folded }
  })
  return { blocks: changed ? out : blocks, changed }
}

// ---------------------------------------------------------------------------
// 3. tool results: word/line boundaries, surrogate safety, head / head-tail
// ---------------------------------------------------------------------------

function isWordChar(char) {
  return char !== undefined && /\S/.test(char)
}

function findWhitespaceBackward(content, cutIndex) {
  const windowStart = Math.max(0, cutIndex - TOOL_TRUNCATION_LOOKBACK)
  for (let i = cutIndex; i > windowStart; i--) {
    if (!isWordChar(content[i - 1])) return i - 1
  }
  return -1
}

function findWhitespaceForward(content, cutIndex) {
  const windowEnd = Math.min(content.length, cutIndex + TOOL_TRUNCATION_LOOKBACK)
  for (let i = cutIndex; i < windowEnd; i++) {
    if (!isWordChar(content[i])) return i
  }
  return -1
}

function backOffToWordBoundary(content, cutIndex) {
  const onWordBoundary = !isWordChar(content[cutIndex - 1]) || !isWordChar(content[cutIndex])
  if (onWordBoundary) return cutIndex
  const backward = findWhitespaceBackward(content, cutIndex)
  if (backward !== -1) return backward
  const forward = findWhitespaceForward(content, cutIndex)
  if (forward !== -1) return forward
  return cutIndex
}

// A cut between a high and a low surrogate pair leaves half a character, which
// is neither a word boundary nor valid text: emoji and CJK never offer a space
// to back off to. Step back (or forward for tail) one unit instead.
function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff
}

function avoidSplitSurrogate(text, cutIndex) {
  if (cutIndex <= 0 || cutIndex >= text.length) return cutIndex
  return isHighSurrogate(text.charCodeAt(cutIndex - 1)) && isLowSurrogate(text.charCodeAt(cutIndex))
    ? cutIndex - 1
    : cutIndex
}

function avoidSplitSurrogateForward(text, cutIndex) {
  if (cutIndex <= 0 || cutIndex >= text.length) return cutIndex
  return isHighSurrogate(text.charCodeAt(cutIndex - 1)) && isLowSurrogate(text.charCodeAt(cutIndex))
    ? cutIndex + 1
    : cutIndex
}

function findHeadCut(text, budget) {
  if (budget < text.length && text[budget] !== "\n" && text[budget - 1] !== "\n") {
    const windowStart = Math.max(0, budget - TOOL_TRUNCATION_LOOKBACK)
    for (let i = budget - 1; i >= windowStart; i--) {
      if (text[i] === "\n") return i
    }
  }
  return backOffToWordBoundary(text, budget)
}

function findTailCut(text, target) {
  const windowEnd = Math.min(text.length, target + TOOL_TRUNCATION_LOOKBACK)
  for (let i = target; i < windowEnd; i++) {
    if (text[i] === "\n") return i + 1
  }
  if (!isWordChar(text[target - 1]) || !isWordChar(text[target])) return target
  const forward = findWhitespaceForward(text, target)
  if (forward !== -1) return forward + 1
  const backward = findWhitespaceBackward(text, target)
  if (backward !== -1) return backward + 1
  return target
}

function cutTextHead(text, maxLength) {
  const cutIndex = avoidSplitSurrogate(text, backOffToWordBoundary(text, maxLength))
  const result = text.slice(0, cutIndex) + TRUNCATION_SUFFIX
  return result.length < text.length ? result : text
}

function cutTextHeadTail(text, maxLength) {
  const headBudget = Math.floor(maxLength * HEAD_RATIO)
  const tailBudget = maxLength - headBudget
  const headEnd = avoidSplitSurrogate(text, findHeadCut(text, headBudget))
  const tailStart = avoidSplitSurrogateForward(text, findTailCut(text, text.length - tailBudget))
  if (tailStart <= headEnd) return text
  const omitted = tailStart - headEnd
  const result = text.slice(0, headEnd) + "\n...[truncated " + omitted + " chars]...\n" + text.slice(tailStart)
  return result.length < text.length ? result : text
}

function cutText(text, maxLength, mode) {
  if (text.length <= maxLength) return text
  return mode === "head-tail" ? cutTextHeadTail(text, maxLength) : cutTextHead(text, maxLength)
}

function cutTextParts(parts, maxLength, mode, textPredicate) {
  const textIndices = []
  let totalLen = 0
  for (let i = 0; i < parts.length; i++) {
    if (textPredicate(parts[i])) {
      textIndices.push(i)
      totalLen += parts[i].text.length
    }
  }
  if (totalLen <= maxLength || textIndices.length === 0) {
    return { parts, changed: false }
  }
  if (textIndices.length === 1) {
    const idx = textIndices[0]
    const cut = cutText(parts[idx].text, maxLength, mode)
    if (cut === parts[idx].text) return { parts, changed: false }
    const out = parts.slice()
    out[idx] = { ...parts[idx], text: cut }
    return { parts: out, changed: true }
  }

  const out = mode === "head-tail"
    ? cutMultiPartsHeadTail(parts, textIndices, totalLen, maxLength, textPredicate)
    : cutMultiPartsHead(parts, maxLength, textPredicate)
  if (!out) return { parts, changed: false }

  let afterLen = 0
  for (let i = 0; i < out.length; i++) {
    if (textPredicate(out[i])) afterLen += out[i].text.length
  }
  if (afterLen >= totalLen) return { parts, changed: false }
  return { parts: out, changed: true }
}

function cutMultiPartsHead(parts, maxLength, textPredicate) {
  let remaining = maxLength
  let truncated = false
  const out = []
  let lastTextOutIdx = -1
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!textPredicate(part)) {
      out.push(part)
      continue
    }
    if (truncated) continue
    if (part.text.length <= remaining) {
      out.push(part)
      lastTextOutIdx = out.length - 1
      remaining -= part.text.length
    } else {
      truncated = true
      if (remaining === 0) {
        if (lastTextOutIdx !== -1) {
          out[lastTextOutIdx] = { ...out[lastTextOutIdx], text: out[lastTextOutIdx].text + TRUNCATION_SUFFIX }
        }
      } else {
        const cutIndex = avoidSplitSurrogate(part.text, backOffToWordBoundary(part.text, remaining))
        out.push({ ...part, text: part.text.slice(0, cutIndex) + TRUNCATION_SUFFIX })
      }
    }
  }
  return out
}

function cutMultiPartsHeadTail(parts, textIndices, totalLen, maxLength, textPredicate) {
  const headBudget = Math.floor(maxLength * HEAD_RATIO)
  const tailBudget = maxLength - headBudget

  const headKeep = new Map()
  let remHead = headBudget
  let headLen = 0
  let headLastOrigIdx = -1
  let headCutOffsetInLast = 0
  for (let j = 0; j < textIndices.length; j++) {
    const idx = textIndices[j]
    const t = parts[idx].text
    if (remHead <= 0) break
    if (t.length <= remHead) {
      headKeep.set(idx, t)
      headLen += t.length
      remHead -= t.length
      headLastOrigIdx = idx
      headCutOffsetInLast = t.length
    } else {
      const cut = avoidSplitSurrogate(t, findHeadCut(t, remHead))
      if (cut > 0) {
        headKeep.set(idx, t.slice(0, cut))
        headLen += cut
        headLastOrigIdx = idx
        headCutOffsetInLast = cut
      }
      break
    }
  }

  const tailKeep = new Map()
  let remTail = tailBudget
  let tailLen = 0
  let tailFirstOrigIdx = parts.length
  let tailStartOffsetInFirst = 0
  for (let j = textIndices.length - 1; j >= 0; j--) {
    const idx = textIndices[j]
    const t = parts[idx].text
    if (remTail <= 0) break
    if (t.length <= remTail) {
      tailKeep.set(idx, t)
      tailLen += t.length
      remTail -= t.length
      tailFirstOrigIdx = idx
      tailStartOffsetInFirst = 0
    } else {
      const start = avoidSplitSurrogateForward(t, findTailCut(t, t.length - remTail))
      if (start < t.length) {
        tailKeep.set(idx, t.slice(start))
        tailLen += t.length - start
        tailFirstOrigIdx = idx
        tailStartOffsetInFirst = start
      }
      break
    }
  }

  if (headLastOrigIdx > tailFirstOrigIdx) return null
  if (headLastOrigIdx === tailFirstOrigIdx && headCutOffsetInLast >= tailStartOffsetInFirst) return null
  const omitted = totalLen - headLen - tailLen
  if (omitted <= 0) return null

  const marker = "\n...[truncated " + omitted + " chars]...\n"
  const out = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!textPredicate(part)) {
      out.push(part)
      continue
    }
    const h = headKeep.get(i)
    const tl = tailKeep.get(i)
    if (h !== undefined && tl !== undefined) {
      out.push({ ...part, text: h + marker + tl })
    } else if (h !== undefined) {
      const text = i === headLastOrigIdx ? h + marker : h
      out.push({ ...part, text })
    } else if (tl !== undefined) {
      const text = headLen === 0 && i === tailFirstOrigIdx ? marker + tl : tl
      out.push({ ...part, text })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// 4. canonical equality for adjacent duplicate message removal
// ---------------------------------------------------------------------------

// Every field counts, and key order does not: JSON.stringify alone would call
// the same message different because a body wrote its keys in another order.
function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]"
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}"
  }
  return JSON.stringify(value) ?? "null"
}

// ---------------------------------------------------------------------------
// Chat / Anthropic (body.messages + optional opt-in body.system)
// ---------------------------------------------------------------------------

function isAssistantMsg(msg) {
  return Boolean(msg && msg.role === "assistant")
}

function isPlainTextBlock(block) {
  return Boolean(block && typeof block === "object" && block.type === "text" && typeof block.text === "string")
}

function trimAnthropicSystem(sys, opts) {
  if (typeof sys === "string") {
    const folded = foldText(sys, opts)
    return folded === sys ? sys : folded
  }
  if (!Array.isArray(sys)) return sys
  let changed = false
  let cur = sys

  if (opts.foldContentBlocks) {
    const r = foldTextArray(cur, isPlainTextBlock, opts)
    if (r.changed) {
      cur = r.blocks
      changed = true
    }
  }

  const seen = new Set()
  let dedupeChanged = false
  const out = []
  for (let i = 0; i < cur.length; i++) {
    const block = cur[i]
    if (!isPlainTextBlock(block)) {
      out.push(block)
      continue
    }
    const key = block.text.trim()
    if (seen.has(key)) {
      dedupeChanged = true
      continue
    }
    seen.add(key)
    out.push(block)
  }
  if (dedupeChanged) {
    cur = out
    changed = true
  }
  return changed ? cur : sys
}

function foldMessagesWhitespace(messages, opts) {
  const start = turnStart(messages, isAssistantMsg)
  if (start === 0) return messages
  let changed = false
  const out = messages.map((msg, index) => {
    if (index >= start) return msg
    if (!msg || typeof msg !== "object") return msg
    if (opts.preserveSystemPrompt && isSystemRole(msg.role, opts.trimDeveloper)) return msg
    if (typeof msg.content === "string") {
      const folded = foldText(msg.content, opts)
      if (folded === msg.content) return msg
      changed = true
      return { ...msg, content: folded }
    }
    if (opts.foldContentBlocks && Array.isArray(msg.content)) {
      const r = foldTextArray(msg.content, isPlainTextBlock, opts)
      if (!r.changed) return msg
      changed = true
      return { ...msg, content: r.blocks }
    }
    return msg
  })
  return changed ? out : messages
}

function dropRepeatedSystemMessages(messages, opts) {
  if (opts.preserveSystemPrompt) return messages
  const start = turnStart(messages, isAssistantMsg)
  if (start === 0) return messages
  const seen = new Set()
  let changed = false
  const out = messages.filter((msg, index) => {
    if (index >= start) return true
    if (!msg || !isSystemRole(msg.role, opts.trimDeveloper) || typeof msg.content !== "string") return true
    const key = msg.role + "\0" + msg.content.trim()
    if (seen.has(key)) {
      changed = true
      return false
    }
    seen.add(key)
    return true
  })
  return changed ? out : messages
}

function cutToolResultBlocks(msg, opts) {
  if (msg.role !== "user" || !Array.isArray(msg.content)) {
    return { message: msg, changed: false }
  }
  let changed = false
  const content = msg.content.map((block) => {
    if (!block || typeof block !== "object" || block.type !== "tool_result") return block
    if (opts.preserveToolErrors && block.is_error === true) return block
    const inner = block.content
    if (typeof inner === "string") {
      const cut = cutText(inner, opts.maxToolLength, opts.truncationMode)
      if (cut === inner) return block
      changed = true
      return { ...block, content: cut }
    }
    if (Array.isArray(inner)) {
      const r = cutTextParts(inner, opts.maxToolLength, opts.truncationMode, isPlainTextBlock)
      if (r.changed) {
        changed = true
        return { ...block, content: r.parts }
      }
      return block
    }
    return block
  })
  if (changed) return { message: { ...msg, content }, changed: true }
  return { message: msg, changed: false }
}

function cutMessagesToolResults(messages, opts) {
  const start = turnStart(messages, isAssistantMsg)
  if (start === 0) return messages
  let changed = false
  const out = messages.map((msg, index) => {
    if (index >= start) return msg
    if (!msg || typeof msg !== "object") return msg
    if (msg.role === "tool" && typeof msg.content === "string") {
      const cut = cutText(msg.content, opts.maxToolLength, opts.truncationMode)
      if (cut === msg.content) return msg
      changed = true
      return { ...msg, content: cut }
    }
    const r = cutToolResultBlocks(msg, opts)
    if (r.changed) changed = true
    return r.message
  })
  return changed ? out : messages
}

function dropRepeatedChatMessages(messages, opts) {
  const start = turnStart(messages, isAssistantMsg)
  if (start === 0) return messages
  let changed = false
  const out = []
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (!msg || typeof msg !== "object") {
      out.push(msg)
      continue
    }
    if (i >= start || (opts.preserveSystemPrompt && isSystemRole(msg.role, opts.trimDeveloper))) {
      out.push(msg)
      continue
    }
    const previous = i > 0 ? messages[i - 1] : undefined
    if (
      i > 0 &&
      msg.role !== "tool" &&
      previous &&
      typeof previous === "object" &&
      previous.role === msg.role &&
      canonical(previous) === canonical(msg)
    ) {
      changed = true
      continue
    }
    out.push(msg)
  }
  return changed ? out : messages
}

function trimMessagesRequest(body, opts) {
  const messages = body.messages
  if (messages.length === 0) return
  if (turnStart(messages, isAssistantMsg) === 0) return

  let nextSystem = body.system
  if (opts.trimAnthropicSystem && !opts.preserveSystemPrompt && body.system !== undefined) {
    nextSystem = trimAnthropicSystem(body.system, opts)
  }

  let next = foldMessagesWhitespace(messages, opts)
  next = dropRepeatedSystemMessages(next, opts)
  if (opts.compressToolResults) next = cutMessagesToolResults(next, opts)
  next = dropRepeatedChatMessages(next, opts)

  if (next === messages && nextSystem === body.system) return

  const out = { ...body }
  if (next !== messages) out.messages = next
  if (nextSystem !== body.system) out.system = nextSystem
  return out
}

// ---------------------------------------------------------------------------
// OpenAI Responses API (opt-in via trimResponses: true)
// ---------------------------------------------------------------------------

function isResponsesModelItem(item) {
  return Boolean(item && typeof item === "object" && (item.role === "assistant" || item.type === "function_call"))
}

function isResponsesMessageItem(item) {
  return Boolean(item && typeof item === "object" && typeof item.role === "string" && (item.type === undefined || item.type === "message"))
}

function isResponsesTextPart(part) {
  return Boolean(
    part &&
      typeof part === "object" &&
      (part.type === "input_text" || part.type === "output_text" || part.type === "text") &&
      typeof part.text === "string",
  )
}

function extractResponsesSystemText(item, trimDeveloper) {
  if (!isResponsesMessageItem(item) || !isSystemRole(item.role, trimDeveloper)) return null
  if (typeof item.content === "string") return item.content.trim()
  if (Array.isArray(item.content) && item.content.length === 1 && isResponsesTextPart(item.content[0])) {
    return item.content[0].text.trim()
  }
  return null
}

function foldResponsesWhitespace(input, opts) {
  const start = turnStart(input, isResponsesModelItem)
  if (start === 0) return input
  let changed = false
  const out = input.map((item, index) => {
    if (index >= start) return item
    if (!isResponsesMessageItem(item)) return item
    if (opts.preserveSystemPrompt && isSystemRole(item.role, opts.trimDeveloper)) return item
    if (typeof item.content === "string") {
      const folded = foldText(item.content, opts)
      if (folded === item.content) return item
      changed = true
      return { ...item, content: folded }
    }
    if (opts.foldContentBlocks && Array.isArray(item.content)) {
      const r = foldTextArray(item.content, isResponsesTextPart, opts)
      if (!r.changed) return item
      changed = true
      return { ...item, content: r.blocks }
    }
    return item
  })
  return changed ? out : input
}

function dropRepeatedResponsesSystems(input, opts) {
  if (opts.preserveSystemPrompt) return input
  const start = turnStart(input, isResponsesModelItem)
  if (start === 0) return input
  const seen = new Set()
  let changed = false
  const out = input.filter((item, index) => {
    if (index >= start) return true
    const text = extractResponsesSystemText(item, opts.trimDeveloper)
    if (text === null) return true
    const key = item.role + "\0" + text
    if (seen.has(key)) {
      changed = true
      return false
    }
    seen.add(key)
    return true
  })
  return changed ? out : input
}

function cutResponsesToolOutputs(input, opts) {
  const start = turnStart(input, isResponsesModelItem)
  if (start === 0) return input
  let changed = false
  const out = input.map((item, index) => {
    if (index >= start) return item
    if (!item || typeof item !== "object" || item.type !== "function_call_output") return item
    if (typeof item.output === "string") {
      const cut = cutText(item.output, opts.maxToolLength, opts.truncationMode)
      if (cut === item.output) return item
      changed = true
      return { ...item, output: cut }
    }
    if (Array.isArray(item.output)) {
      const r = cutTextParts(item.output, opts.maxToolLength, opts.truncationMode, isResponsesTextPart)
      if (!r.changed) return item
      changed = true
      return { ...item, output: r.parts }
    }
    return item
  })
  return changed ? out : input
}

function dropRepeatedResponsesItems(input, opts) {
  const start = turnStart(input, isResponsesModelItem)
  if (start === 0) return input
  let changed = false
  const out = []
  for (let i = 0; i < input.length; i++) {
    const item = input[i]
    if (!isResponsesMessageItem(item)) {
      out.push(item)
      continue
    }
    if (i >= start || (opts.preserveSystemPrompt && isSystemRole(item.role, opts.trimDeveloper))) {
      out.push(item)
      continue
    }
    const previous = i > 0 ? input[i - 1] : undefined
    if (
      i > 0 &&
      isResponsesMessageItem(previous) &&
      previous.role === item.role &&
      canonical(previous) === canonical(item)
    ) {
      changed = true
      continue
    }
    out.push(item)
  }
  return changed ? out : input
}

function trimResponsesRequest(body, opts) {
  const input = body.input
  if (input.length === 0) return
  if (turnStart(input, isResponsesModelItem) === 0) return

  let next = foldResponsesWhitespace(input, opts)
  next = dropRepeatedResponsesSystems(next, opts)
  if (opts.compressToolResults) next = cutResponsesToolOutputs(next, opts)
  next = dropRepeatedResponsesItems(next, opts)

  if (next === input) return
  return { ...body, input: next }
}

// ---------------------------------------------------------------------------
// Gemini API (opt-in via trimGemini: true)
// ---------------------------------------------------------------------------

function isGeminiModelItem(item) {
  return Boolean(item && typeof item === "object" && item.role === "model")
}

function isGeminiFoldableTextPart(part) {
  return Boolean(
    part &&
      typeof part === "object" &&
      typeof part.text === "string" &&
      !part.thought &&
      !part.thoughtSignature,
  )
}

function hasGeminiProtectedPart(item) {
  if (!item || typeof item !== "object" || !Array.isArray(item.parts)) return false
  for (let i = 0; i < item.parts.length; i++) {
    const p = item.parts[i]
    if (!p || typeof p !== "object") continue
    if (p.functionCall || p.functionResponse || p.thoughtSignature) return true
  }
  return false
}

function foldGeminiWhitespace(contents, opts) {
  const start = turnStart(contents, isGeminiModelItem)
  if (start === 0) return contents
  let changed = false
  const out = contents.map((item, index) => {
    if (index >= start) return item
    if (!item || typeof item !== "object" || !Array.isArray(item.parts)) return item
    const r = foldTextArray(item.parts, isGeminiFoldableTextPart, opts)
    if (!r.changed) return item
    changed = true
    return { ...item, parts: r.blocks }
  })
  return changed ? out : contents
}

// Keep short fields (such as stderr or exit_code) whole and split the
// remaining maxToolLength budget only across oversized string fields.
function cutGeminiFunctionResponse(resp, opts) {
  if (opts.preserveToolErrors && typeof resp.error === "string" && resp.error.length > 0) return null
  const keys = Object.keys(resp)
  const strKeys = []
  let totalLen = 0
  for (let i = 0; i < keys.length; i++) {
    const v = resp[keys[i]]
    if (typeof v === "string") {
      strKeys.push(keys[i])
      totalLen += v.length
    }
  }
  if (totalLen <= opts.maxToolLength || strKeys.length === 0) return null

  let budget = opts.maxToolLength
  let pending = strKeys
  while (pending.length > 0) {
    const share = Math.floor(budget / pending.length)
    const nextPending = []
    let kept = 0
    for (let i = 0; i < pending.length; i++) {
      const k = pending[i]
      if (resp[k].length <= share) {
        kept += resp[k].length
      } else {
        nextPending.push(k)
      }
    }
    if (nextPending.length === pending.length) break
    budget -= kept
    pending = nextPending
  }
  if (pending.length === 0) return null

  const baseShare = Math.floor(budget / pending.length)
  const extra = budget - baseShare * pending.length
  const nextResp = { ...resp }
  let changed = false
  let afterLen = totalLen
  for (let i = 0; i < pending.length; i++) {
    const k = pending[i]
    const fieldBudget = baseShare + (i === 0 ? extra : 0)
    if (fieldBudget <= 0) continue
    const cut = cutText(resp[k], fieldBudget, opts.truncationMode)
    if (cut.length < resp[k].length) {
      nextResp[k] = cut
      afterLen -= resp[k].length - cut.length
      changed = true
    }
  }
  if (!changed || afterLen >= totalLen) return null
  return nextResp
}

function cutGeminiToolResults(contents, opts) {
  const start = turnStart(contents, isGeminiModelItem)
  if (start === 0) return contents
  let changed = false
  const out = contents.map((item, index) => {
    if (index >= start) return item
    if (!item || typeof item !== "object" || !Array.isArray(item.parts)) return item
    let partsChanged = false
    const nextParts = item.parts.map((part) => {
      if (!part || typeof part !== "object") return part
      const fr = part.functionResponse
      if (!fr || typeof fr !== "object" || !fr.response || typeof fr.response !== "object" || Array.isArray(fr.response)) {
        return part
      }
      const nextResp = cutGeminiFunctionResponse(fr.response, opts)
      if (!nextResp) return part
      partsChanged = true
      return { ...part, functionResponse: { ...fr, response: nextResp } }
    })
    if (!partsChanged) return item
    changed = true
    return { ...item, parts: nextParts }
  })
  return changed ? out : contents
}

function dropRepeatedGeminiContents(contents) {
  const start = turnStart(contents, isGeminiModelItem)
  if (start === 0) return contents
  let changed = false
  const out = []
  for (let i = 0; i < contents.length; i++) {
    const item = contents[i]
    if (!item || typeof item !== "object" || i >= start || hasGeminiProtectedPart(item)) {
      out.push(item)
      continue
    }
    const previous = i > 0 ? contents[i - 1] : undefined
    if (
      i > 0 &&
      previous &&
      typeof previous === "object" &&
      !hasGeminiProtectedPart(previous) &&
      previous.role === item.role &&
      canonical(previous) === canonical(item)
    ) {
      changed = true
      continue
    }
    out.push(item)
  }
  return changed ? out : contents
}

function trimGeminiRequest(body, opts) {
  const contents = body.contents
  if (contents.length === 0) return
  if (turnStart(contents, isGeminiModelItem) === 0) return

  let next = foldGeminiWhitespace(contents, opts)
  if (opts.compressToolResults) next = cutGeminiToolResults(next, opts)
  next = dropRepeatedGeminiContents(next)

  if (next === contents) return
  return { ...body, contents: next }
}
