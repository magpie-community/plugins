// Reversible edits for the remote agent configs.
//
// A disconnect must remove only the values this plugin wrote, not restore a
// whole-file snapshot: the user (or the agent itself) may have added projects,
// MCP servers, sign-in state or other settings while the connection was live.
// At connect we keep the exact content we wrote in the manifest; at disconnect
// we compare current vs written vs the original backup:
//   - a value still equal to what we wrote is put back to its original value
//     (or removed when it did not exist);
//   - a value the user changed is left alone.
// JSON files are merged as trees; TOML/YAML/other files use a reverse line
// patch of the original -> written diff.

import { parseJsonc } from "./jsonc.mjs"

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

function equal(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => equal(v, b[i]))
  }
  if (isObject(a) && isObject(b)) {
    const ak = Object.keys(a)
    const bk = Object.keys(b)
    return ak.length === bk.length && ak.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  }
  return false
}

function unmergeValue(current, written, original, hasOriginal) {
  if (equal(current, written)) return { value: original, has: hasOriginal }
  if (!isObject(current) || !isObject(written)) return { value: current, has: true }
  const out = { ...current }
  for (const key of Object.keys(written)) {
    if (!Object.hasOwn(current, key)) continue
    const origHas = isObject(original) && Object.hasOwn(original, key)
    if (isObject(current[key]) && isObject(written[key])) {
      const r = unmergeValue(current[key], written[key], origHas ? original[key] : undefined, origHas)
      if (r.has) out[key] = r.value
      else delete out[key]
    } else if (equal(current[key], written[key])) {
      if (origHas) out[key] = original[key]
      else delete out[key]
    }
  }
  return { value: out, has: true }
}

// unmergeJson returns the reverted JSON text, or null when the three texts are
// not JSON/JSONC objects.
export function unmergeJson(currentText, writtenText, originalText) {
  let current
  let written
  let original
  try {
    current = parseJsonc(currentText)
    written = JSON.parse(writtenText)
  } catch {
    return null
  }
  if (!isObject(current) || !isObject(written)) return null
  let hasOriginal = false
  if (originalText !== null && originalText !== undefined) {
    try {
      original = parseJsonc(originalText)
      if (!isObject(original)) return null
      hasOriginal = true
    } catch {
      return null
    }
  }
  return JSON.stringify(unmergeValue(current, written, original, hasOriginal).value, null, 2) + "\n"
}

function lineToken(line, table) {
  const t = line.trim()
  if (/^\[[^\]]+\]$/.test(t)) return `H:${t}`
  const kv = /^([A-Za-z0-9_.@"-]+)\s*[=:]/.exec(t)
  if (kv && !t.startsWith("#")) return `K:${table}|${kv[1]}`
  return `R:${line}`
}

function tokenize(lines) {
  const out = []
  let table = ""
  for (const line of lines) {
    const t = line.trim()
    if (/^\[[^\]]+\]$/.test(t)) table = t
    else if (/^[A-Za-z0-9_.-]+\s*$/.test(t) && table && !t.includes("=")) {
      // indented YAML key maybe; keep raw
    }
    out.push(lineToken(line, table))
  }
  return out
}

function blockEnd(lines, i) {
  const first = lines[i] || ""
  if (!/=\s*\[/.test(first)) return i
  let balance = 0
  for (const ch of first) {
    if (ch === "[") balance++
    else if (ch === "]") balance--
  }
  if (balance <= 0) return i
  for (let j = i + 1; j < lines.length; j++) {
    for (const ch of lines[j]) {
      if (ch === "[") balance++
      else if (ch === "]") balance--
    }
    if (balance <= 0) return j
  }
  return lines.length - 1
}

function keyHunks(original, written) {
  const n = original.length
  const m = written.length
  if (n * m > 4_000_000) return null
  const ot = tokenize(original)
  const wt = tokenize(written)
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = ot[i] === wt[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const hunks = []
  let i = 0
  let j = 0
  let before = []
  let after = []
  const flush = () => {
    if (before.length || after.length) hunks.push({ before, after })
    before = []
    after = []
  }
  while (i < n || j < m) {
    if (i < n && j < m && ot[i] === wt[j]) {
      flush()
      if (original[i] === written[j]) {
        i++
        j++
      } else {
        // Same key/header line with a changed value. Keep the whole multi-line
        // value (a TOML array, for example) in one replacement.
        const iEnd = blockEnd(original, i)
        const jEnd = blockEnd(written, j)
        hunks.push({ before: original.slice(i, iEnd + 1), after: written.slice(j, jEnd + 1) })
        i = iEnd + 1
        j = jEnd + 1
      }
      continue
    }
    if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) {
      after.push(written[j++])
    } else if (i < n) {
      before.push(original[i++])
    }
  }
  flush()
  return hunks
}

function findBlock(lines, block, from = 0) {
  if (!block.length) return -1
  outer: for (let i = from; i + block.length <= lines.length; i++) {
    for (let j = 0; j < block.length; j++) {
      if (lines[i + j] !== block[j]) continue outer
    }
    return i
  }
  return -1
}

// unmergeText reverses the original -> written line changes on current. A hunk
// the user has since edited is left untouched (the whole block no longer
// matches); unrelated additions in current stay.
export function unmergeText(currentText, writtenText, originalText) {
  const current = String(currentText ?? "").split("\n")
  const written = String(writtenText ?? "").split("\n")
  const original = String(originalText ?? "").split("\n")
  const hunks = keyHunks(original, written)
  if (!hunks) return null
  const out = current.slice()
  let changed = false
  let from = 0
  for (const hunk of hunks) {
    // A pure deletion has no written text to locate in current. Our merges
    // replace or append values, so leaving that hunk alone is the safe choice.
    if (!hunk.after.length) continue
    const at = findBlock(out, hunk.after, from)
    if (at < 0) continue
    out.splice(at, hunk.after.length, ...hunk.before)
    from = at + hunk.before.length
    changed = true
  }
  return changed ? out.join("\n") : null
}

// unmergeContent returns { content, deleted }. content === null means the file
// did not exist before the connect and still holds exactly what we wrote.
export function unmergeContent({ current, written, original }) {
  const text = String(current ?? "")
  const wrote = String(written ?? "")
  if (text === wrote) {
    return { content: original === null || original === undefined ? null : String(original), deleted: original === null || original === undefined }
  }
  const json = unmergeJson(text, wrote, original)
  if (json !== null) return { content: json, deleted: false }
  const patched = unmergeText(text, wrote, original)
  if (patched !== null) return { content: patched, deleted: false }
  return { content: text, deleted: false }
}
