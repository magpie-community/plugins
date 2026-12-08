// Ported from agy-cli's spilled.mjs (packages/agy-cli, MIT License,
// Copyright (c) 2026 DylanLIiii, gitxm, yce). The path rules and the
// selectors are kept. This copy adds what agy-tui needs: a read is answered
// only for a confirmed conversation id, only for a file under that
// conversation's brain folder, and only when this turn's transcript has a
// tool step that names it. Anything else is left to the client or answered
// with an explicit "not readable here" result; no file is opened.
import fs from "node:fs"
import path from "node:path"

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SAFE_STEP = /^[A-Za-z0-9_-]{1,64}$/
const SPILLED_TAIL = /^[\\/]brain[\\/][^\\/\s'"`;|&<>()]+[\\/]\.system_generated[\\/]steps[\\/][^\\/\s'"`;|&<>()]+[\\/]output\.txt/i
const COMMAND_KEY = /^(?:command|commands|cmd|code|script|source)$/i
const SHELL_NAME = /bash|shell|command|exec|eval|python|terminal|powershell|repl|^sh$|^js$/i
const READ_TOOL = /read|view/i

// The largest saved output read into memory, as the port spec asks. A
// larger one gets an error result instead of filling the plugin's memory.
export const SPILLED_MAX_BYTES = 16 * 1024 * 1024

const isWindows = process.platform === "win32"
const foldPath = (value) => isWindows ? String(value).replace(/\//g, "\\").toLowerCase() : String(value)
const samePath = (a, b) => foldPath(path.resolve(a)) === foldPath(path.resolve(b))
const SHORT_NAME = /(?:^|[\\/])[^\\/]*~\d[^\\/]*(?=[\\/]|$)/

function canonicalPath(target) {
  for (const resolve of [fs.realpathSync.native, fs.realpathSync]) {
    try {
      const real = resolve?.(target)
      if (real) return real
    } catch {}
  }
  return ""
}

function hasShortName(value) {
  return isWindows && SHORT_NAME.test(String(value ?? ""))
}

function safeId(id) {
  return typeof id === "string" && id !== "." && id !== ".." && SAFE_ID.test(id)
}

// decodeSpilledPathArg takes a path the way a tool may spell it: a plain
// path or a file:// URL with no host, query, fragment or encoded dot,
// slash, backslash, null or percent. "" for anything else.
function decodeSpilledPathArg(raw) {
  if (typeof raw !== "string" || !raw || /[\0\r\n]/.test(raw)) return ""
  let file = raw
  if (/^file:/i.test(file)) {
    if (!/^file:\/\/(?:localhost)?\/[^?#\r\n]*$/i.test(file)) return ""
    if (/%(?:00|2e|2f|5c|25)/i.test(file)) return ""
    try {
      file = decodeURIComponent(file.replace(/^file:\/\/(?:localhost)?/i, ""))
    } catch {
      return ""
    }
    if (isWindows && /^\/[A-Za-z]:[\\/]/.test(file)) file = file.slice(1)
  }
  if (/[\0\r\n]/.test(file)) return ""
  if (isWindows) {
    file = file.replace(/\//g, "\\")
    if (/^[a-z]:\\/.test(file)) file = file[0].toUpperCase() + file.slice(1)
  }
  return file
}

// A path that mentions a saved step output, even one that is spelled with
// `..`: used to decide that a call is about a saved output at all. Whether
// it is really this conversation's is decide later, and strictly.
function looksSpilled(value) {
  const text = String(value ?? "")
  return /[\\/]\.system_generated[\\/]steps[\\/]/i.test(text) && /[\\/]output\.txt(?::|$)/i.test(text)
}

function literalStep(candidate, base, conversationId) {
  const normalized = isWindows ? candidate.replace(/\//g, "\\") : candidate
  const prefix = path.join(base, "brain", conversationId, ".system_generated", "steps") + path.sep
  const suffix = path.sep + "output.txt"
  if (!foldPath(normalized).startsWith(foldPath(prefix))) return ""
  if (!foldPath(normalized).endsWith(foldPath(suffix))) return ""
  if (normalized.length <= prefix.length + suffix.length) return ""
  const step = normalized.slice(prefix.length, normalized.length - suffix.length)
  return SAFE_STEP.test(step) && !step.includes(path.sep) && !step.includes("/") ? step : ""
}

function literalConversation(candidate, base) {
  const normalized = isWindows ? candidate.replace(/\//g, "\\") : candidate
  const prefix = path.join(base, "brain") + path.sep
  const suffix = path.sep + "output.txt"
  if (!foldPath(normalized).startsWith(foldPath(prefix))) return null
  if (!foldPath(normalized).endsWith(foldPath(suffix))) return null
  const rest = normalized.slice(prefix.length, normalized.length - suffix.length)
  const parts = rest.split(isWindows ? "\\" : "/")
  if (parts.length !== 4) return null
  const [id, generated, steps, step] = parts
  const same = (left, right) => foldPath(left) === foldPath(right)
  if (!same(generated, ".system_generated") || !same(steps, "steps")) return null
  return safeId(id) && SAFE_STEP.test(step) ? { id, step } : null
}

// verifyOwn proves that the literal path under the confirmed conversation is
// a regular file with no link on the way, and returns its real path.
function verifyOwn(base, conversationId, step, decoded) {
  let cur = base
  try {
    for (const segment of ["brain", conversationId, ".system_generated", "steps", step]) {
      cur = path.join(cur, segment)
      const stat = fs.lstatSync(cur)
      if (stat.isSymbolicLink() || !stat.isDirectory()) return { kind: "unsafe" }
    }
    const expected = path.join(cur, "output.txt")
    const stat = fs.lstatSync(expected)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) return { kind: "unsafe" }
    const real = canonicalPath(decoded)
    const expectedReal = canonicalPath(expected)
    if (!real || !expectedReal || !samePath(real, expectedReal)) return { kind: "unsafe" }
    return { kind: "own", real, step }
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return { kind: "missing" }
    return { kind: "unsafe" }
  }
}

// classify says what a path that names a saved output is: this
// conversation's regular file ("own"), another conversation's under the
// same account ("other-conversation"), one that is not under this account's
// agy folder ("outside"), one that can't be trusted as a regular file of
// the conversation ("unsafe"), or one whose file is gone ("missing").
// null when the value does not name a saved output at all.
function classify(agyDir, conversationId, value, sessionAgyDir = "") {
  const decoded = decodeSpilledPathArg(value)
  if (!decoded || !path.isAbsolute(decoded)) return looksSpilled(value) ? { kind: "unsafe" } : null
  const canonical = isWindows ? canonicalPath(decoded) : ""
  const target = canonical || decoded
  if (!looksSpilled(target)) {
    if (isWindows && hasShortName(decoded) && (!canonical || hasShortName(target)) && shortAgyHint(decoded)) return { kind: "short-name" }
    return looksSpilled(value) ? { kind: "unsafe" } : null
  }
  if (isWindows && hasShortName(decoded) && (!canonical || hasShortName(canonical))) return { kind: "short-name" }
  const bases = new Set([path.resolve(agyDir)])
  const realAgyDir = canonicalPath(agyDir)
  if (realAgyDir) bases.add(realAgyDir)
  if (sessionAgyDir) {
    bases.add(path.resolve(sessionAgyDir))
    const realSession = canonicalPath(sessionAgyDir)
    if (realSession) bases.add(realSession)
  }
  const accountBases = [...bases].filter((base) => {
    if (base === path.resolve(agyDir)) return true
    return realAgyDir ? samePath(base, realAgyDir) : false
  })
  for (const base of bases) {
    const step = literalStep(target, base, conversationId)
    if (!step) continue
    const hit = verifyOwn(base, conversationId, step, target)
    if (hit.kind !== "own") return hit
    // A path through the turn's session HOME is only this conversation's
    // output when its real path is the account's own brain file.
    const accountHit = accountBases.map((account) => {
      const authored = literalStep(hit.real, account, conversationId)
      return authored ? verifyOwn(account, conversationId, authored, hit.real) : { kind: "unsafe" }
    }).find((candidate) => candidate.kind === "own")
    return accountHit ?? { kind: "unsafe" }
  }
  for (const base of bases) {
    const other = literalConversation(target, base)
    if (other) return { kind: "other-conversation", ...other }
  }
  return { kind: "outside" }
}

function spilledReal(agyDir, conversationId, file, sessionAgyDir = "") {
  const hit = classify(agyDir, conversationId, file, sessionAgyDir)
  return hit?.kind === "own" ? hit.real : null
}

class TextError extends Error {
  constructor(message) {
    super(message)
    this.name = "TextError"
  }
}

const UTF8 = new TextDecoder("utf-8", { fatal: true })

function readText(real) {
  const bytes = fs.readFileSync(real)
  if (!bytes.length) return ""
  if (bytes.includes(0)) throw new TextError("the file contains a NUL byte (binary data)")
  try {
    return UTF8.decode(bytes)
  } catch {
    throw new TextError("the file is not valid UTF-8")
  }
}

function fileLines(real) {
  const text = readText(real)
  if (!text) return []
  const lines = text.split("\n")
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
  return lines.map((line) => line.endsWith("\r") ? line.slice(0, -1) : line)
}

// A path with Oh My Pi's selector after it: the path and the selector
// ("" for none); null when what follows output.txt isn't a selector.
function splitSelector(value) {
  const at = isWindows ? value.toLowerCase().lastIndexOf("output.txt") : value.lastIndexOf("output.txt")
  if (at < 0) return null
  const end = at + "output.txt".length
  const rest = value.slice(end)
  if (!rest) return { file: value, selector: "" }
  if (!rest.startsWith(":")) return null
  return { file: value.slice(0, end), selector: rest.slice(1) }
}

const RANGE_CHUNK = /^L?(\d+)(?:(\.\.|[-+])L?(\d+)?)?$/i

function parseSelector(selector) {
  if (!selector) return { raw: false, pick: (count) => [[1, count]] }
  let raw = false
  const lists = []
  for (const chunk of selector.split(":")) {
    if (/^raw$/i.test(chunk)) raw = true
    else lists.push(chunk)
  }
  if (lists.length > 1) return null
  if (!lists.length) return raw ? { raw, pick: (count) => [[1, count]] } : null
  const ranges = []
  let tail = 0
  for (const part of lists[0].split(",")) {
    const back = /^-(\d+)$/.exec(part)
    if (back) {
      if (Number(back[1]) < 1) return null
      tail = Math.max(tail, Number(back[1]))
      continue
    }
    const m = RANGE_CHUNK.exec(part)
    if (!m) return null
    const from = Number(m[1])
    if (from < 1) return null
    const sep = m[2] === ".." ? "-" : m[2]
    const rhs = m[3] === undefined ? undefined : Number(m[3])
    if (sep === "+") {
      if (!(rhs >= 1)) return null
      ranges.push([from, from + rhs - 1])
    } else if (sep === "-") {
      if (rhs !== undefined && rhs < from) return null
      ranges.push([from, rhs ?? Infinity])
    } else {
      ranges.push([from, from])
    }
  }
  return {
    raw,
    pick(count) {
      const all = tail ? [...ranges, [Math.max(1, count - tail + 1), count]] : ranges
      return mergeRanges(all.map(([from, to]) => [from, Math.min(to, count)]))
    },
  }
}

function mergeRanges(ranges) {
  const sorted = ranges.filter(([from, to]) => from <= to).sort((a, b) => a[0] - b[0])
  const out = []
  for (const [from, to] of sorted) {
    const last = out.at(-1)
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to)
    else out.push([from, to])
  }
  return out
}

function positive(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

function argumentRange(args, count) {
  if (Array.isArray(args.view_range) && args.view_range.length === 2) {
    const from = Math.max(1, positive(args.view_range[0]) || 1)
    const end = Number(args.view_range[1])
    return [[from, end === -1 || !Number.isFinite(end) ? count : Math.min(count, Math.floor(end))]]
  }
  const from = Math.max(1, positive(args.offset))
  const limit = positive(args.limit)
  return [[from, limit ? Math.min(count, from - 1 + limit) : count]]
}

function numbered(lines, ranges) {
  const out = []
  for (const [from, to] of ranges) for (let n = from; n <= to; n++) out.push(`${String(n).padStart(6)}\t${lines[n - 1]}`)
  return out.join("\n")
}

function plain(lines, ranges) {
  const out = []
  for (const [from, to] of ranges) for (let n = from; n <= to; n++) out.push(lines[n - 1])
  return out.join("\n")
}

function answer(text, lines) {
  if (!text && lines.length && !(lines.length === 1 && lines[0] === "")) text = `(nothing in that range: the file has ${lines.length} lines)`
  return { content: [{ type: "text", text }], isError: false }
}

function failed(text) {
  return { content: [{ type: "text", text }], isError: true }
}

// Every string in value with the key it sits under (an array's items under
// the array's key), however deep.
function strings(value, key = "", out = []) {
  if (typeof value === "string") out.push({ key, value })
  else if (Array.isArray(value)) for (const item of value) strings(item, key, out)
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) strings(v, k, out)
  return out
}

function rootVariants(agyDir) {
  const roots = new Set([path.resolve(agyDir)])
  const real = canonicalPath(agyDir)
  if (real) roots.add(real)
  for (const root of [...roots]) {
    roots.add(root.replace(/\\/g, "/"))
    roots.add(root.replace(/\//g, "\\"))
  }
  return [...roots]
}

// The saved outputs a command or code names, by the folder's path in it.
// conversationId, when given, keeps only that conversation's paths.
function namedIn(agyDir, text, conversationId = "") {
  const found = new Set()
  for (const root of rootVariants(agyDir)) {
    const hay = isWindows ? text.toLowerCase() : text
    const needle = isWindows ? root.toLowerCase() : root
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
      const m = SPILLED_TAIL.exec(text.slice(at + root.length))
      if (!m) continue
      const full = text.slice(at, at + root.length + m[0].length)
      if (!conversationId || literalStep(full, root, conversationId)) found.add(full)
    }
  }
  return [...found]
}

// --- shell -----------------------------------------------------------

function shellStages(command) {
  let text = command.trim().replace(/\s+(?:2>\s*\/dev\/null|2>&1|2>\$null)\s*$/i, "")
  const stages = [[]]
  let word = null
  const push = () => { if (word !== null) stages.at(-1).push(word); word = null }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end < 0) return null
      word = (word ?? "") + text.slice(i + 1, end)
      i = end
    } else if (c === '"') {
      let j = i + 1
      let s = ""
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === "\\" && j + 1 < text.length && /["\\$`]/.test(text[j + 1])) s += text[++j]
        else if (/[$`]/.test(text[j])) return null
        else s += text[j]
      }
      if (j >= text.length) return null
      word = (word ?? "") + s
      i = j
    } else if (c === "|") {
      if (text[i + 1] === "|") return null
      push()
      stages.push([])
    } else if (/\s/.test(c)) {
      push()
    } else if (/[;&<>`$(){}*?]/.test(c)) {
      return null
    } else if (c === "\\" && i + 1 < text.length && !/[A-Za-z0-9_.-]/.test(text[i + 1])) {
      word = (word ?? "") + text[++i]
    } else {
      word = (word ?? "") + c
    }
  }
  push()
  return stages.every((stage) => stage.length) ? stages : null
}

function countArg(words, i) {
  const w = words[i]
  let m = /^-n(.*)$/.exec(w) || /^--lines=(.*)$/.exec(w)
  if (m) return m[1] ? { value: m[1], used: 1 } : words[i + 1] !== undefined ? { value: words[i + 1], used: 2 } : null
  m = /^-(\d+)$/.exec(w)
  if (m) return { value: m[1], used: 1 }
  return null
}

function shellStage(words) {
  const [cmd, ...rest] = words
  const name = cmd.toLowerCase()
  const files = []
  if (name === "cat" || name === "type" || name === "get-content" || name === "gc") {
    let number = false
    let first = 0
    let last = 0
    for (let i = 0; i < rest.length; i++) {
      const w = rest[i]
      if (name === "cat" && w === "-n") number = true
      else if (/^-(?:path|literalpath|lp)$/i.test(w) && rest[i + 1] !== undefined) files.push(rest[++i])
      else if (/^-(?:totalcount|head|first)$/i.test(w) && positive(rest[i + 1])) first = positive(rest[++i])
      else if (/^-(?:tail|last)$/i.test(w) && positive(rest[i + 1])) last = positive(rest[++i])
      else if (/^-(?:raw|encoding)$/i.test(w)) { if (/^-encoding$/i.test(w)) i++ }
      else if (w.startsWith("-") && w !== "-") return null
      else files.push(w)
    }
    return {
      files,
      run(lines) {
        let out = lines
        if (first) out = out.slice(0, first)
        if (last) out = out.slice(-last)
        return number ? out.map((line, i) => `${String(i + 1).padStart(6)}\t${line}`) : out
      },
    }
  }
  if (name === "head" || name === "tail") {
    let count = "10"
    for (let i = 0; i < rest.length; i++) {
      const n = countArg(rest, i)
      if (n) { count = n.value; i += n.used - 1; continue }
      if (rest[i].startsWith("-")) return null
      files.push(rest[i])
    }
    const m = /^(\+)?(\d+)$/.exec(count)
    if (!m) return null
    const n = Number(m[2])
    if (name === "head") return m[1] ? null : { files, run: (lines) => lines.slice(0, n) }
    return { files, run: (lines) => m[1] ? lines.slice(Math.max(0, n - 1)) : n ? lines.slice(-n) : [] }
  }
  if (name === "sed") {
    let quiet = false
    let script = null
    for (const w of rest) {
      if (w === "-n") quiet = true
      else if (script === null && !w.startsWith("-")) script = w
      else if (w.startsWith("-")) return null
      else files.push(w)
    }
    const m = script && /^(\d+)(?:,(\d+|\$))?p$/.exec(script.trim())
    if (!quiet || !m) return null
    const from = Number(m[1])
    const to = m[2] === undefined ? from : m[2] === "$" ? Infinity : Number(m[2])
    return { files, run: (lines) => lines.slice(Math.max(0, from - 1), to) }
  }
  if (name === "select-object" || name === "select") {
    let first = 0
    let last = 0
    let skip = 0
    for (let i = 0; i < rest.length; i++) {
      const w = rest[i]
      const n = positive(rest[i + 1])
      if (/^-first$/i.test(w) && n) { first = n; i++ }
      else if (/^-last$/i.test(w) && n) { last = n; i++ }
      else if (/^-skip$/i.test(w) && n) { skip = n; i++ }
      else return null
    }
    return {
      files,
      run(lines) {
        let out = lines.slice(skip)
        if (first) out = out.slice(0, first)
        if (last) out = out.slice(-last)
        return out
      },
    }
  }
  return null
}

function shellRead(agyDir, conversationId, command, real, sessionAgyDir = "") {
  const stages = shellStages(command)
  if (!stages) return null
  let lines = null
  for (const [index, words] of stages.entries()) {
    const stage = shellStage(words)
    if (!stage) return null
    if (index === 0) {
      if (stage.files.length !== 1 || spilledReal(agyDir, conversationId, stage.files[0], sessionAgyDir) !== real) return null
      lines = stage.run(fileLines(real))
    } else {
      if (stage.files.length) return null
      lines = stage.run(lines)
    }
  }
  return lines.join("\n")
}

// --- code ------------------------------------------------------------

const PY_STRING = String.raw`[rR]?(?:"([^"\\\n]*)"|'([^'\\\n]*)')`
const PY_TEXT_ARGS = String.raw`(?:\s*(?:encoding\s*=\s*)?["'][\w-]+["'])?(?:\s*,\s*errors\s*=\s*["'][\w-]+["'])?`
const PY_OPEN_ARGS = String.raw`(?:\s*,\s*(?:mode\s*=\s*)?["']rt?["'])?(?:\s*,\s*encoding\s*=\s*["'][\w-]+["'])?(?:\s*,\s*errors\s*=\s*["'][\w-]+["'])?`
const PY_READ = new RegExp(String.raw`^(?:print\s*\(\s*)?(?:(?:pathlib\s*\.\s*)?Path\s*\(\s*${PY_STRING}\s*\)\s*\.\s*read_text\s*\(${PY_TEXT_ARGS}\s*\)|open\s*\(\s*${PY_STRING}${PY_OPEN_ARGS}\s*\)\s*\.\s*read\s*\(\s*\))\s*(?:\)\s*)?;?$`)
const JS_STRING = String.raw`(?:"([^"\\\n]*)"|'([^'\\\n]*)'|\x60([^\x60\\$\n]*)\x60)`
const JS_READ = new RegExp(String.raw`^(?:console\s*\.\s*log\s*\(\s*|return\s+)?(?:await\s+)?(?:(?:(?:fs|require\s*\(\s*["'](?:node:)?fs["']\s*\))\s*\.\s*)?readFileSync\s*\(\s*${JS_STRING}\s*,\s*(?:["']utf-?8["']|\{\s*encoding\s*:\s*["']utf-?8["']\s*\})\s*\)|(?:fs\s*\.\s*promises\s*\.\s*|fsp\s*\.\s*)?readFile\s*\(\s*${JS_STRING}\s*,\s*["']utf-?8["']\s*\)|Bun\s*\.\s*file\s*\(\s*${JS_STRING}\s*\)\s*\.\s*text\s*\(\s*\))\s*(?:\)\s*)?;?$`)
const CODE_PREAMBLE = /^\s*(?:import\s+[\w.]+(?:\s+as\s+\w+)?|from\s+[\w.]+\s+import\s+[\w, ]+|import\s+(?:\*\s+as\s+)?\w+\s+from\s+["'][\w:/-]+["'];?|import\s+\{[\w\s,]+\}\s+from\s+["'][\w:/-]+["'];?|(?:const|let|var)\s+(?:\w+|\{[\w\s,]+\})\s*=\s*(?:await\s+import|require)\s*\(\s*["'][\w:/-]+["']\s*\);?)\s*$/

function codeRead(agyDir, conversationId, code, real, sessionAgyDir = "") {
  const body = code.split("\n").filter((line) => line.trim() && !line.trim().startsWith("#") && !CODE_PREAMBLE.test(line))
  if (body.length !== 1) return null
  const statement = body[0].trim()
  const m = PY_READ.exec(statement) || JS_READ.exec(statement)
  if (!m) return null
  const opened = (statement.match(/\(/g) || []).length
  const closed = (statement.match(/\)/g) || []).length
  if (opened !== closed) return null
  const named = m.slice(1).find((group) => group !== undefined)
  if (spilledReal(agyDir, conversationId, named, sessionAgyDir) !== real) return null
  return readText(real)
}

// --- this turn's transcript ------------------------------------------

function resultContent(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null
  const type = String(row.type ?? row.Type ?? "").toUpperCase()
  if (type === "USER_INPUT" || type === "PLANNER_RESPONSE") return null
  if (type === "GENERIC" || (type.includes("TOOL") && type.includes("RESULT"))) {
    return row.content ?? row.Content ?? null
  }
  const key = Object.keys(row).find((name) => /^(?:tool_result|toolResult)$/.test(name) && row[name] != null)
  return key ? row[key] : null
}

function plainFile(file) {
  try {
    const stat = fs.lstatSync(file)
    return !stat.isSymbolicLink() && stat.isFile() && stat.nlink === 1
  } catch {
    return false
  }
}

function plainDir(file) {
  try {
    const stat = fs.lstatSync(file)
    return !stat.isSymbolicLink() && stat.isDirectory()
  } catch {
    return false
  }
}

// The transcript names a saved output in a tool result, and that row is at
// or after this logical turn's first line. The output itself is never
// confirmed from the model's own read call: the row must be a result row.
function transcriptConfirms(agyDir, conversationId, step, { transcriptLine = 0 } = {}) {
  const brain = path.join(agyDir, "brain")
  const conversation = path.join(brain, conversationId)
  const generated = path.join(conversation, ".system_generated")
  const logs = path.join(generated, "logs")
  const file = path.join(logs, "transcript_full.jsonl")
  if (![brain, conversation, generated, logs].every(plainDir) || !plainFile(file)) return false
  let text = ""
  try {
    text = fs.readFileSync(file, "utf8")
  } catch {
    return false
  }
  const lines = text.split("\n")
  const start = Number.isInteger(transcriptLine) && transcriptLine > 0 ? transcriptLine : 0
  if (start >= lines.length) return false
  const tails = new Set([
    path.join("brain", conversationId, ".system_generated", "steps", step, "output.txt"),
    path.join("brain", conversationId, ".system_generated", "steps", step, "output.txt").replace(/\\/g, "/"),
    path.join("brain", conversationId, ".system_generated", "steps", step, "output.txt").replace(/\//g, "\\"),
  ])
  const contains = (value) => {
    const hay = isWindows ? value.toLowerCase() : value
    return [...tails].some((tail) => hay.includes(isWindows ? tail.toLowerCase() : tail))
  }
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    const foundStep = row.step_index ?? row.stepIndex
    if (foundStep != null && String(foundStep) !== String(step)) continue
    const content = resultContent(row)
    if (content == null) continue
    if (strings(content).some(({ value }) => contains(value))) return true
  }
  return false
}

// --- the call ---------------------------------------------------------

function readToolName(name) {
  return READ_TOOL.test(String(name ?? ""))
}

function shortAgyHint(value) {
  const text = String(value ?? "")
  return /[\\/]\.system_generated[\\/]/i.test(text) || /[\\/]brain[\\/]/i.test(text)
}

function textFailure(error) {
  return failed(`This saved tool output cannot be read back as text: ${error.message}.`)
}

function fileSize(real) {
  try {
    return fs.statSync(real).size
  } catch {
    return null
  }
}

function answerCall(agyDir, name, args, { readTool = "", here = false, conversationId = "", sessionHome = "", transcriptLine = 0, maxBytes = SPILLED_MAX_BYTES } = {}) {
  if (!agyDir || typeof name !== "string" || !args || typeof args !== "object" || Array.isArray(args)) return null
  if (!safeId(conversationId)) return null
  const sessionAgyDir = sessionHome ? path.join(sessionHome, ".gemini", "antigravity-cli") : ""
  const foundStrings = strings(args)
  const refs = []
  const add = (ref) => {
    if (!refs.some((item) => item.kind === ref.kind && item.value === ref.value && item.file === ref.file && (item.selector ?? null) === (ref.selector ?? null))) refs.push(ref)
  }

  if (readToolName(name) || args.command === "view") {
    const paths = foundStrings.filter(({ value }) => /^(?:file:\/\/|[\\/]|[A-Za-z]:[\\/])/.test(value.trim()))
    const spilled = []
    for (const { value } of paths) {
      const trimmed = value.trim()
      const split = splitSelector(trimmed)
      const file = split ? split.file : trimmed
      if (split || looksSpilled(file)) spilled.push({ value: trimmed, file, selector: split ? split.selector : null })
    }
    if (spilled.length > 1 || (spilled.length === 1 && paths.length > 1)) {
      return failed("This saved tool output cannot be read back: the call names more than one path. Read the saved output by itself.")
    }
    for (const ref of spilled) add({ kind: "path", ...ref })
  }

  for (const { key, value } of foundStrings) {
    if (!(COMMAND_KEY.test(key) || SHELL_NAME.test(name))) continue
    const roots = [agyDir, sessionAgyDir].filter(Boolean)
    const own = roots.flatMap((root) => namedIn(root, value, conversationId))
    const all = roots.flatMap((root) => namedIn(root, value))
    for (const file of new Set([...own, ...all])) add({ kind: "command", value, file })
  }
  if (!refs.length) {
    if (isWindows && foundStrings.some(({ value }) => hasShortName(value) && shortAgyHint(value))) {
      return failed("This saved tool output cannot be read back: the path uses a Windows 8.3 short name that could not be expanded. Use its long path.")
    }
    return null
  }

  const hits = refs.map((ref) => ({ ...ref, hit: classify(agyDir, conversationId, ref.file, sessionAgyDir) })).filter(({ hit }) => hit)
  if (!hits.length) {
    if (isWindows && refs.some(({ file }) => hasShortName(file) && shortAgyHint(file))) {
      return failed("This saved tool output cannot be read back: the path uses a Windows 8.3 short name that could not be expanded. Use its long path.")
    }
    return null
  }

  if (hits.some(({ hit }) => hit.kind === "short-name")) return failed("This saved tool output cannot be read back: the path uses a Windows 8.3 short name that could not be expanded. Use its long path.")
  const other = hits.find(({ hit }) => hit.kind === "other-conversation")
  if (other) return failed(`This saved tool output cannot be read back: it belongs to another conversation (${other.hit.id}), not this turn's confirmed conversation.`)
  if (hits.some(({ hit }) => hit.kind === "outside")) return failed("This saved tool output cannot be read back: the path is outside this account's agy folder.")
  if (hits.some(({ hit }) => hit.kind === "unsafe")) return failed("This saved tool output cannot be read back: the path is not a regular output file of the confirmed conversation (a traversal, a link, or a non-file).")
  if (hits.some(({ hit }) => hit.kind === "missing")) return failed("This saved tool output cannot be read back: the file is gone or was never written.")

  const own = hits.filter(({ hit }) => hit.kind === "own")
  const reals = [...new Set(own.map(({ hit }) => hit.real))]
  if (reals.length !== 1) return failed("This call names more than one saved tool output; it is not read back.")
  const real = reals[0]
  const step = own[0].hit.step
  if (!transcriptConfirms(agyDir, conversationId, step, { transcriptLine })) {
    return failed("This saved tool output cannot be read back: no tool result in this turn's transcript points to it.")
  }
  const size = fileSize(real)
  if (size == null) return failed("This saved tool output cannot be read back: the file could not be read.")
  if (size > maxBytes) return failed(`This saved tool output is too large to read back (${size} bytes; limit ${maxBytes}).`)

  const pathRef = own.find(({ kind }) => kind === "path")
  if (pathRef) {
    if (Object.hasOwn(args, "limit")) {
      const limit = Number(args.limit)
      if (!Number.isFinite(limit) || limit <= 0) return failed("This saved tool output cannot be read back: limit must be a positive number.")
    }
    const selector = pathRef.selector ? parseSelector(pathRef.selector) : null
    if (pathRef.selector && !selector) {
      return failed(`Invalid selector ':${pathRef.selector}'. Use :N, :N-M, :N+K, :N- (open-ended), :-N (last N lines), a comma-separated list of ranges, :raw, or a range with raw (e.g. :raw:50-100).`)
    }
    let lines
    try {
      lines = fileLines(real)
    } catch (error) {
      if (error instanceof TextError) return textFailure(error)
      return failed("This saved tool output cannot be read back: the file could not be read.")
    }
    const ranges = selector ? selector.pick(lines.length) : argumentRange(args, lines.length)
    return answer(selector?.raw ? plain(lines, ranges) : numbered(lines, ranges), lines)
  }

  for (const ref of own.filter(({ kind }) => kind === "command")) {
    let text = null
    try {
      text = shellRead(agyDir, conversationId, ref.value, real, sessionAgyDir) ?? codeRead(agyDir, conversationId, ref.value, real, sessionAgyDir)
    } catch (error) {
      if (error instanceof TextError) return textFailure(error)
      text = null
    }
    if (text !== null) return { content: [{ type: "text", text }], isError: false }
  }
  if (here) return null
  const shown = own[0].file
  const how = readTool ? `with ${readTool} on that path (a line range as ${readTool} takes it), or ` : ""
  return failed(`${shown} is where this session saves tool outputs, which may not be the machine ${name} runs on, so this call isn't run. Read it ${how}with a command that only reads it: cat, head -n N, tail -n N or sed -n 'A,Bp' on that path alone.`)
}

// spilledOutput answers a call that reads a saved output of the confirmed
// conversation, or returns null to leave the call to the client. A call
// that does name such an output but can't be read safely gets an explicit
// { isError: true } result instead. conversationId is required; without it
// nothing is answered.
export function spilledOutput(agyDir, name, args, options = {}) {
  try {
    return answerCall(agyDir, name, args, options)
  } catch {
    return null
  }
}

// readTool is the client's read tool, when it has one, as the model is told
// how to read a saved output the plugin won't answer for.
function clientToolName(tool) {
  return String(tool?.client ?? tool?.name ?? "").replace(/^mcp_[A-Za-z0-9_-]+_/, "")
}

function readToolOf(tools) {
  if (!Array.isArray(tools)) return ""
  const plain = tools.map(clientToolName)
  const exact = plain.find((name) => /^(?:read|read_file|view|view_file)$/i.test(name))
  return exact ?? plain.find((name) => READ_TOOL.test(name)) ?? ""
}

// spilledForTurn is the turn entry point. home is the account's HOME and
// conversationId is the id the turn has confirmed; transcriptLine is the
// first transcript line of this logical turn (0 for a new conversation).
// The returned object is what the helper's call resolver sends:
// { content: [{ type: "text", text }], isError }, or null when the call is
// not a saved-output read at all.
export function spilledForTurn(home, tools, call, { conversationId = "", sessionHome = "", transcriptLine = null, maxBytes = SPILLED_MAX_BYTES, here = false } = {}) {
  try {
    if (typeof home !== "string" || !home || !safeId(conversationId)) return null
    if (!Number.isInteger(transcriptLine) || transcriptLine < 0) return null
    if (!call || typeof call.name !== "string" || !call.arguments || typeof call.arguments !== "object") return null
    return spilledOutput(path.join(home, ".gemini", "antigravity-cli"), call.name, call.arguments, {
      readTool: readToolOf(tools),
      here,
      conversationId,
      sessionHome,
      transcriptLine,
      maxBytes,
    })
  } catch {
    return null
  }
}
