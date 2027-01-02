import { createHash } from "node:crypto"
import { contentBlocksOf, extractInstructions } from "./anthropic.mjs"

const textBlocks = (content) => contentBlocksOf(content).filter((block) => block.type === "text" && typeof block.text === "string")
const textOf = (content) => textBlocks(content).map((block) => block.text).join("\n\n")
const lastText = (body) => {
  const last = body?.messages?.at(-1)
  return last?.role === "user" ? textBlocks(last.content).at(-1)?.text.trim() ?? "" : ""
}

export function canonicalBody(body) {
  const messages = body?.messages
  if (!Array.isArray(messages)) return body
  let count = 0
  while (messages[count]?.role === "system") count++
  if (!count || count === messages.length) return body
  const system = [extractInstructions(body), ...messages.slice(0, count).map((message) => textOf(message.content))]
    .filter((text) => text.trim()).join("\n\n")
  return { ...body, system, messages: messages.slice(count) }
}

export function promptSuggestionAsk(body) {
  const text = lastText(body)
  return text.startsWith("[SUGGESTION MODE:") && text.includes("Reply with ONLY the suggestion")
}

export const AGENT_SUMMARY_SCOPE = "agent-summary"

export function agentSummaryAsk(body) {
  const text = lastText(body)
  return text.startsWith("Describe your ") && text.includes(" in 3-5 words")
}

export function requestSessionScope(fetchInput, init, body) {
  const headers = new Headers(init?.headers ?? fetchInput?.headers)
  const raw = headers.get("x-magpie-session")?.trim() ?? ""
  const session = /^magpie-[0-9a-f]{24}$/.test(raw) ? "" : raw.slice(0, 128)
  const subagent = headers.get("x-magpie-subagent")?.trim().slice(0, 64) ?? ""
  const user = typeof body?.metadata?.user_id === "string" ? body.metadata.user_id : ""
  return session || subagent || user ? JSON.stringify([session, subagent, user]) : ""
}

const WORKDIR_MOVE_RE = /^(?:\s*- )?Primary working directory: (.+) \(was (.+)\)$/gm
const WORKDIR_OPENING_RE = /(?:Primary working directory|^\s*(?:-\s*)?Working directory|Current working directory): *([^\r\n]+)$|<cwd>([^<\r\n]+)<\/cwd>/gm

export function namedWorkDirectory(body, rawHeader, preInstructions = undefined) {
  let named = rawHeader || ""
  try { named = decodeURIComponent(named) } catch {}
  const instructions = preInstructions !== undefined ? preInstructions : extractInstructions(body)
  const messages = body?.messages ?? []
  let firstMoveWas = null
  let lastMoveNow = null
  const scanMoves = (text) => {
    if (!text || !text.includes("(was ")) return
    WORKDIR_MOVE_RE.lastIndex = 0
    let match
    while ((match = WORKDIR_MOVE_RE.exec(text)) !== null) {
      if (firstMoveWas === null) firstMoveWas = match[2].trim()
      lastMoveNow = match[1].trim()
    }
  }
  scanMoves(instructions)
  for (const message of messages) {
    if (message?.role === "assistant") continue
    scanMoves(textOf(message.content))
  }
  if (firstMoveWas !== null && (!named || named === lastMoveNow)) return firstMoveWas
  if (named) return named
  let lastMatch = null
  const scanOpening = (text) => {
    if (!text) return
    WORKDIR_OPENING_RE.lastIndex = 0
    let match
    while ((match = WORKDIR_OPENING_RE.exec(text)) !== null) {
      lastMatch = match[1] || match[2]
    }
  }
  scanOpening(instructions)
  for (const message of messages) {
    if (message?.role === "assistant") break
    scanOpening(textOf(message?.content))
  }
  return lastMatch ? lastMatch.trim().replace(/^[`'"]+|[`'"][.,:]?$/g, "") : ""
}

export function workDirNote(workDir) {
  return `The caller's working directory is ${JSON.stringify(workDir)}. Use the caller's environment for tool paths and commands. The bridge's temporary workspace holds agent configuration.`
}

export function outputFormatReminder(body) {
  const format = body?.output_config?.format ?? body?.response_format
  const schema = format?.schema ?? format?.json_schema?.schema
  let requirement
  if (format?.type === "json_schema" && schema && typeof schema === "object") {
    requirement = `Respond with a single JSON value conforming to this schema: ${JSON.stringify(schema)}`
  } else if (format?.type === "json_object") {
    requirement = "Respond with a single JSON object."
  }
  return requirement ? [{ type: "text", text: `<system-reminder>\n${requirement} Omit Markdown fences and surrounding prose.\n</system-reminder>` }] : []
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
  return value
}

const signature = (value) => JSON.stringify(sorted(value))
const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 24)

function normalizedBlock(block) {
  if (block.type === "thinking" || block.type === "redacted_thinking") return null
  if (block.type === "text") return block.text ? { type: "text", text: block.text } : null
  if (block.type === "image" || block.type === "document") {
    const source = block.source ?? {}
    const { data, ...rest } = source
    return { type: block.type, title: block.title, source: { ...rest, digest: typeof data === "string" ? digest(data) : undefined } }
  }
  if (block.type === "tool_use") return { type: block.type, id: block.id, name: block.name, input: sorted(block.input ?? {}) }
  if (block.type === "tool_result") {
    const content = Array.isArray(block.content) ? block.content.map((item) => typeof item === "string" ? { type: "text", text: item } : item).filter(Boolean) : contentBlocksOf(block.content)
    return { type: block.type, id: block.tool_use_id, error: !!block.is_error, blocks: content.map(normalizedBlock).filter(Boolean) }
  }
  return sorted(block)
}

const HISTORY_ROWS = Symbol("historyRows")

function sameValueExact(a, b) {
  if (a === b) return true
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) {
    if (typeof a === "number" && typeof b === "number") {
      return !Number.isFinite(a) && !Number.isFinite(b)
    }
    return false
  }
  const arrA = Array.isArray(a)
  if (arrA !== Array.isArray(b)) return false
  if (arrA) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      const av = a[i] === undefined ? null : a[i]
      const bv = b[i] === undefined ? null : b[i]
      if (!sameValueExact(av, bv)) return false
    }
    return true
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  let countA = 0
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i]
    const av = a[k]
    if (av === undefined) continue
    countA++
    if (!Object.hasOwn(b, k) || b[k] === undefined || !sameValueExact(av, b[k])) return false
  }
  let countB = 0
  for (let i = 0; i < keysB.length; i++) {
    if (b[keysB[i]] !== undefined) countB++
  }
  return countA === countB
}

export function historyRows(messages) {
  if (Array.isArray(messages) && messages[HISTORY_ROWS]) return messages
  const rows = (messages ?? []).map((message) => ({
    role: message?.role,
    blocks: Array.isArray(message?.blocks) ? message.blocks : contentBlocksOf(message?.content).map(normalizedBlock).filter(Boolean),
  }))
  Object.defineProperty(rows, HISTORY_ROWS, { value: true })
  return rows
}

// Reuse the already normalized prefix. In particular, avoid hashing old
// attachments again or holding their raw data while a tool round is paused.
export function appendHistory(messages, message) {
  const rows = historyRows(messages).concat(historyRows([message]))
  Object.defineProperty(rows, HISTORY_ROWS, { value: true })
  return rows
}

export function messageDigest(message) {
  return message ? signature(historyRows([message])[0]) : ""
}

function collapsed(rows, { preserveIds = false } = {}) {
  const ids = new Map()
  const runs = []
  for (const row of rows) {
    if (!row.blocks.length) continue
    if (runs.at(-1)?.role !== row.role) runs.push({ role: row.role, blocks: [] })
    const target = runs.at(-1).blocks
    for (const block of row.blocks) {
      let normalized = { ...block }
      if (block.type === "tool_use") {
        if (!ids.has(block.id)) ids.set(block.id, ids.size)
        if (!preserveIds && block.id) normalized.id = ids.get(block.id)
      } else if (!preserveIds && block.type === "tool_result" && ids.has(block.id)) {
        normalized.id = ids.get(block.id)
      } else if (block.type === "text" && target.at(-1)?.type === "text") {
        normalized = { type: "text", text: target.pop().text + block.text }
      }
      target.push(normalized)
    }
  }
  return runs
}

export function sameHistory(expected, actual) {
  return sameValueExact(collapsed(historyRows(expected)), collapsed(historyRows(actual)))
}

const PLACEHOLDER_SOURCE = String.raw`\{\{\s*[A-Za-z][A-Za-z0-9_]*_[A-Za-z2-7]{8}\s*\}\}|(?<![\p{L}\p{N}_])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_[a-z2-7]{8}(?![\p{L}\p{N}_])`
// A token is a placeholder, a word (with the '.' and '-' inside it, so a
// key is one token with its head), a run of space, or one other character.
const MASK_TOKEN_RE = new RegExp(`${PLACEHOLDER_SOURCE}|[\\p{L}\\p{N}_](?:[\\p{L}\\p{N}_.-]*[\\p{L}\\p{N}_])?|\\s+|[^]`, "gu")
// The longest text one placeholder stands in for, in characters.
const MASKED_VALUE_MAX = 1024
// The most token edits one text's comparison looks through.
const MASK_DIFF_MAX_EDITS = 256

// Two texts are the same but for masking when every place they differ has
// placeholders alone on one side: a value one request sent as written went
// masked on the other (#7223, 0.1.100), or the model wrote a placeholder
// back mangled. A hunk without a placeholder on either side is a real edit.
// So is one placeholder in place of another (plugins#2160): the suffix is a
// keyed hash of the kind and the value (magpie's redact placeholder()), so
// another suffix or another kind may well be another value. When the local
// model files a value under another kind, or draws its span wider, the
// session starts again: a new session, never one that goes on with the old
// value.
function sameTextUpToMasking(a, b) {
  if (a === b) return true
  // with no placeholder in either, only made-up keys can differ, and they
  // keep the length
  if (!PLACEHOLDER_IN_TEXT_RE.test(a) && !PLACEHOLDER_IN_TEXT_RE.test(b) && a.length !== b.length) return false
  const hunks = tokenHunks(a.match(MASK_TOKEN_RE) || [], b.match(MASK_TOKEN_RE) || [], MASK_DIFF_MAX_EDITS)
  return hunks != null && hunks.every(({ removed, added }) =>
    maskingHunk(removed, added) || maskingHunk(added, removed) || shapedKeyHunk(removed.join(""), added.join("")))
}

// magpie can send a key as a made-up key of its own form (redact's shape.go:
// sk_w3axCByTQgK1Px… as sk_hYQWRBFmdHNI…): the same head, length and
// separators, and the same kind of character in each place, with six or
// more made up. Only a key with a head (sk-, ghp_, xoxb-, AKIA) is shaped,
// so a hash or an id without one that changed is still a real edit.
function shapedKeyHunk(a, b) {
  if (a.length !== b.length || a.length < 8 || !/^[A-Za-z0-9_.-]+$/.test(a) || !/^[A-Za-z0-9_.-]+$/.test(b)) return false
  const head = shapedKeyHead(a)
  if (!head || head !== shapedKeyHead(b)) return false
  let made = 0
  for (let index = 0; index < a.length; index++) {
    if (charKind(a[index]) !== charKind(b[index])) return false
    if (a[index] !== b[index]) made++
  }
  return made >= 6
}

function charKind(ch) {
  return /[a-z]/.test(ch) ? "a" : /[A-Z]/.test(ch) ? "A" : /[0-9]/.test(ch) ? "0" : ch
}

// redact's keyHead
const SHAPED_KEY_PREFIXES = ["sk-ant-api03-", "sk-ant-oat01-", "sk-ant-admin01-", "sk-proj-", "sk-svcacct-", "sk-or-v1-", "github_pat_"]
function shapedKeyHead(value) {
  const prefix = SHAPED_KEY_PREFIXES.find((head) => value.startsWith(head))
  if (prefix) return prefix
  if (value.startsWith("AKIA") || value.startsWith("ASIA")) return value.slice(0, 4)
  return /^[A-Za-z]{1,4}[-_]/.exec(value)?.[0] || ""
}

const PLACEHOLDER_IN_TEXT_RE = new RegExp(PLACEHOLDER_SOURCE, "u")

const PLACEHOLDERS_IN_TEXT_RE = new RegExp(PLACEHOLDER_SOURCE, "gu")

// placeholders (and the space between them) on one side, a value of a
// value's length on the other. The text around the placeholders, when they
// are glued to a word (张三的电话 as {{PERSON_x}}的电话, alice-project as
// {{USER_x}}-project), is the same on both sides, character for character,
// so a word changed beside a placeholder is still a real edit
// (yetone/magpie#7223).
function maskingHunk(placeholders, value) {
  if (!placeholders.length || !value.length) return false
  const masked = placeholders.join("")
  const written = value.join("")
  const found = [...masked.matchAll(PLACEHOLDERS_IN_TEXT_RE)]
  if (!found.length) return false
  const start = found[0].index
  const end = found.at(-1).index + found.at(-1)[0].length
  // only placeholders and the space between them in the middle
  if (masked.slice(start, end).replace(PLACEHOLDERS_IN_TEXT_RE, "").trim()) return false
  // space alone around them is not text of the value's (as before)
  const before = masked.slice(0, start).trim() ? masked.slice(0, start) : ""
  const after = masked.slice(end).trim() ? masked.slice(end) : ""
  if (written.length <= before.length + after.length || !written.startsWith(before) || !written.endsWith(after)) return false
  // the value side placeholders too: the same ones, only mangled (spaces in
  // the braces, braces gone, case changed), or it is another value
  // (plugins#2160)
  const middle = written.slice(before.length, written.length - after.length)
  if (PLACEHOLDER_IN_TEXT_RE.test(middle)) {
    if (middle.replace(PLACEHOLDERS_IN_TEXT_RE, "").trim()) return false
    return samePlaceholders(masked.slice(start, end), middle)
  }
  return written.length - before.length - after.length <= MASKED_VALUE_MAX
}

// Whether two runs of placeholders are the same ones, each read as magpie's
// redact.Restore reads a mangled one: braces and space dropped, case folded.
function samePlaceholders(a, b) {
  const names = (text) => [...text.matchAll(PLACEHOLDERS_IN_TEXT_RE)].map((m) => m[0].replace(/[{}\s]/g, "").toLowerCase()).join(" ")
  return names(a) === names(b)
}

// The places two token lists differ, each as the tokens one has there and
// the other has there (Myers' diff), or null past maxEdits.
function tokenHunks(a, b, maxEdits) {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const x0 = a.slice(start, endA)
  const y0 = b.slice(start, endB)
  const n = x0.length
  const m = y0.length
  if (!n && !m) return []
  const offset = maxEdits + 1
  const v = new Int32Array(2 * maxEdits + 3).fill(-1)
  v[offset + 1] = 0
  const trace = []
  let found = -1
  for (let d = 0; d <= maxEdits && found < 0; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1
      let y = x - k
      while (x < n && y < m && x0[x] === y0[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
  }
  if (found < 0) return null
  // walk back from the end: each step is a token kept, removed or added
  const ops = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d]
    const k = x - y
    const prevK = k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1]) ? k + 1 : k - 1
    const prevX = prev[offset + prevK]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      ops.push(0)
      x--
      y--
    }
    ops.push(x === prevX ? 1 : -1)
    x = prevX
    y = prevY
  }
  ops.reverse()
  const hunks = []
  let i = 0
  let j = 0
  let hunk = null
  for (const op of [...new Array(x).fill(0), ...ops]) {
    if (op === 0) {
      hunk = null
      i++
      j++
      continue
    }
    if (!hunk) {
      hunk = { removed: [], added: [] }
      hunks.push(hunk)
    }
    if (op < 0) hunk.removed.push(x0[i++])
    else hunk.added.push(y0[j++])
  }
  return hunks
}

// Whether two values of the history key are the same but for masking: the
// same shape, the same keys, numbers and flags, and every string the same
// or the same but for masking (sameTextUpToMasking).
function sameUpToMasking(a, b) {
  if (a === b) return true
  if (typeof a === "string" || typeof b === "string") {
    return typeof a === "string" && typeof b === "string" && sameTextUpToMasking(a, b)
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameUpToMasking(item, b[index]))
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false
  const keysA = Object.keys(a).filter((key) => a[key] !== undefined).sort()
  const keysB = Object.keys(b).filter((key) => b[key] !== undefined).sort()
  return keysA.length === keysB.length && keysA.every((key, index) => key === keysB[index] && sameUpToMasking(a[key], b[key]))
}

export function sameHistoryUpToMasking(expected, actual) {
  return sameUpToMasking(collapsed(historyRows(expected)), collapsed(historyRows(actual)))
}

const IMAGE_OMISSIONS = new Set([
  "[An earlier image was left out here to keep this request under its size limit.]",
  "[An earlier image was omitted here to keep this request within the model's image limit.]",
  "[This image is omitted here; the same image appears again later in this conversation.]",
  // Hermes Agent, for an image it took out of an older tool result
  // (agent/compaction/media.py, plugins#3108)
  "[screenshot removed to save context]",
])

// A tool result with an image that Hermes Agent made one string of, its texts
// gone with the image: this and up to 200 characters of the tool's summary.
const HERMES_FLATTENED = "[screenshot removed] "
const HERMES_SUMMARY_MAX = 200

function isHermesFlattened(blocks) {
  const text = blocks.length === 1 && blocks[0].type === "text" ? blocks[0].text : null
  return typeof text === "string" && text.startsWith(HERMES_FLATTENED) &&
    [...text.slice(HERMES_FLATTENED.length)].length <= HERMES_SUMMARY_MAX
}

function isImagePlaceholder(block) {
  return block.type === "text" && typeof block.text === "string" &&
    (IMAGE_OMISSIONS.has(block.text.trim()) || /^\[\d+(?:\.\d+)? MB image left out here: [\s\S]*\]$/.test(block.text.trim()))
}

function sameHistoryUpToImagesRows(left, right) {
  if (left.length !== right.length) return false
  let hasPlaceholder = false
  const pair = (a, b) => {
    if (a.length !== b.length) return null
    const next = [[], []]
    for (let index = 0; index < a.length; index++) {
      const x = a[index]
      const y = b[index]
      const px = isImagePlaceholder(x)
      const py = isImagePlaceholder(y)
      if ((px || py) && (px || x.type === "image") && (py || y.type === "image")) {
        hasPlaceholder = true
        continue
      }
      if (x.type === "tool_result" && y.type === "tool_result") {
        if (isHermesFlattened(y.blocks) && x.blocks.some((block) => block.type === "image" || isImagePlaceholder(block))) {
          hasPlaceholder = true
          next[0].push({ ...x, blocks: [] })
          next[1].push({ ...y, blocks: [] })
          continue
        }
        const children = pair(x.blocks, y.blocks)
        if (!children) return null
        next[0].push({ ...x, blocks: children[0] })
        next[1].push({ ...y, blocks: children[1] })
      } else {
        next[0].push(x)
        next[1].push(y)
      }
    }
    return next
  }
  const pairs = left.map((row, index) => pair(row.blocks, right[index].blocks))
  if (!hasPlaceholder || pairs.some((value) => !value)) return false
  return sameUpToMasking(
    collapsed(left.map((row, index) => ({ ...row, blocks: pairs[index][0] }))),
    collapsed(right.map((row, index) => ({ ...row, blocks: pairs[index][1] }))),
  )
}

export function sameHistoryUpToImages(expected, actual) {
  return sameHistoryUpToImagesRows(historyRows(expected), historyRows(actual))
}

function addsDefaultKeys(left, right) {
  if (sameValueExact(left, right)) return true
  if (!left || !right || typeof left !== "object" || typeof right !== "object" ||
      Array.isArray(left) || Array.isArray(right)) return false
  return Object.keys(left).every((key) => left[key] === undefined || (Object.hasOwn(right, key) && right[key] !== undefined && addsDefaultKeys(left[key], right[key])))
}

function sameToolUseIdentitiesRows(leftRows, rightRows) {
  const opts = { preserveIds: true }
  const left = collapsed(leftRows, opts)
  const right = collapsed(rightRows, opts)
  return left.length === right.length && left.every((row, index) => {
    const other = right[index]
    return row.role === other.role && row.blocks.length === other.blocks.length && row.blocks.every((block, at) => {
      const second = other.blocks[at]
      if (block.type !== "tool_use" || second.type !== "tool_use") return sameValueExact(block, second)
      return typeof block.id === "string" && !!block.id && block.id === second.id && block.name === second.name &&
        (addsDefaultKeys(block.input, second.input) || addsDefaultKeys(second.input, block.input))
    })
  })
}

export function sameToolUseIdentities(expected, actual) {
  return sameToolUseIdentitiesRows(historyRows(expected), historyRows(actual))
}

export function matchesHistory(expected, actual) {
  const leftRows = historyRows(expected)
  const rightRows = historyRows(actual)
  if (sameValueExact(leftRows, rightRows)) return true
  const leftCollapsed = collapsed(leftRows)
  const rightCollapsed = collapsed(rightRows)
  if (leftCollapsed.length === rightCollapsed.length) {
    if (sameValueExact(leftCollapsed, rightCollapsed)) return true
    if (sameUpToMasking(leftCollapsed, rightCollapsed)) return true
  }
  if (sameHistoryUpToImagesRows(leftRows, rightRows)) return true
  return sameToolUseIdentitiesRows(leftRows, rightRows)
}

export function latestAssistantRunStart(history) {
  let start = history.length
  while (start > 0 && history[start - 1]?.role === "assistant") start--
  return start
}

export function lastAssistantCalls(history) {
  return history.slice(latestAssistantRunStart(history))
    .flatMap((message) => contentBlocksOf(message.content).filter((block) => block.type === "tool_use"))
}

export function replayHistoryProblem(body, toolResults) {
  const calls = lastAssistantCalls((body?.messages ?? []).slice(0, -1))
  if (!calls.length) return "no_tool_use"
  const ids = new Set()
  for (const call of calls) {
    if (typeof call.id !== "string" || !call.id || ids.has(call.id)) return "bad_tool_use_id"
    if (typeof call.name !== "string" || !call.name.trim()) return "bad_tool_use_name"
    if (call.input !== undefined && (!call.input || typeof call.input !== "object" || Array.isArray(call.input))) return "bad_tool_use_input"
    ids.add(call.id)
  }
  const answered = new Set()
  for (const result of toolResults) {
    if (!ids.has(result.tool_use_id) || answered.has(result.tool_use_id)) return "unmatched_tool_result"
    answered.add(result.tool_use_id)
  }
  return answered.size === ids.size ? null : "missing_tool_result"
}

export function movedOnVerdict(waitingCallIds, messages) {
  const waiting = new Set(waitingCallIds)
  const last = messages?.findLastIndex((message) => contentBlocksOf(message?.content).some((block) =>
    (block.type === "tool_use" && waiting.has(block.id)) ||
    (block.type === "tool_result" && waiting.has(block.tool_use_id)))) ?? -1
  return last >= 0 && messages.slice(last + 1).some((message) =>
    message?.role === "assistant" && contentBlocksOf(message.content).some((block) =>
      block.type === "tool_use" && typeof block.id === "string" && block.id && !/^toolu_[0-9a-f]{24}$/.test(block.id)))
}
