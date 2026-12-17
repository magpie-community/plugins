// Minimal line-based TOML editor.
//
// Enough to read a summary out of an agent's config.toml and to change the
// handful of keys Magpie owns, without disturbing the user's comments, tables
// or ordering (Codex keeps [projects.*] and [mcp_servers.*] in the same file;
// Grok keeps a [model."..."] table per model). It is not a general TOML
// parser and does not try to be one.

const HEADER_RE = /^\s*(\[\[?)\s*(.+?)\s*(\]\]?)\s*(?:#.*)?$/

export function splitLines(text) {
  const s = String(text ?? "").replace(/\r\n?/g, "\n")
  const lines = s.split("\n")
  if (lines.length && lines[lines.length - 1] === "") lines.pop()
  return lines
}

export function joinLines(lines) {
  const out = lines.join("\n").replace(/\n+$/, "")
  return out.length ? out + "\n" : ""
}

export function normalizeName(raw) {
  const parts = []
  let cur = ""
  let quote = null
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (quote) {
      if (c === "\\" && quote === '"' && i + 1 < raw.length) {
        cur += raw[i + 1]
        i++
        continue
      }
      if (c === quote) {
        quote = null
        continue
      }
      cur += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      continue
    }
    if (c === ".") {
      parts.push(cur.trim())
      cur = ""
      continue
    }
    cur += c
  }
  parts.push(cur.trim())
  return parts.join(".")
}

// headerMatch returns the table name of a header line, or null.
function headerMatch(line) {
  const t = line.trim()
  if (!t.startsWith("[")) return null
  const m = HEADER_RE.exec(line)
  if (!m) return null
  if ((m[1] === "[" && m[3] !== "]") || (m[1] === "[[" && m[3] !== "]]")) return null
  return normalizeName(m[2])
}

function scanValueLine(line, from, state) {
  let i = from
  for (; i < line.length; i++) {
    const c = line[i]
    if (state.quote) {
      if (state.esc) {
        state.esc = false
        continue
      }
      if (c === "\\" && state.quote === '"') {
        state.esc = true
        continue
      }
      if (c === state.quote) state.quote = null
      continue
    }
    if (c === '"' || c === "'") {
      state.quote = c
      continue
    }
    if (c === "#") break
    if (c === "[" || c === "{") state.depth++
    else if (c === "]" || c === "}") state.depth = Math.max(0, state.depth - 1)
  }
  return state
}

// analyze returns the table headers with their line ranges, skipping lines
// that continue a multi-line array or string.
function analyze(lines) {
  const headers = []
  let state = { quote: null, esc: false, depth: 0 }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!state.quote && state.depth === 0) {
      const name = headerMatch(line)
      if (name !== null) {
        headers.push({ name, raw: line.trim(), headerIndex: i })
        continue
      }
    }
    scanValueLine(line, 0, state)
  }
  for (let h = 0; h < headers.length; h++) {
    headers[h].end = h + 1 < headers.length ? headers[h + 1].headerIndex : lines.length
  }
  return headers
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function findKeyLine(lines, start, end, key) {
  const re = new RegExp(`^\\s*(?:${escapeRe(key)}|"${escapeRe(key)}")\\s*=`)
  for (let i = start; i < end; i++) {
    if (re.test(lines[i])) return i
  }
  return -1
}

function valueEndIndex(lines, keyIdx) {
  const eq = lines[keyIdx].indexOf("=")
  const state = { quote: null, esc: false, depth: 0 }
  scanValueLine(lines[keyIdx], eq + 1, state)
  if (!state.quote && state.depth === 0) return keyIdx
  for (let i = keyIdx + 1; i < lines.length; i++) {
    scanValueLine(lines[i], 0, state)
    if (!state.quote && state.depth === 0) return i
  }
  return lines.length - 1
}

function rawValueOf(lines, keyIdx) {
  const eq = lines[keyIdx].indexOf("=")
  if (eq < 0) return ""
  const end = valueEndIndex(lines, keyIdx)
  const parts = [lines[keyIdx].slice(eq + 1)]
  for (let i = keyIdx + 1; i <= end; i++) parts.push(lines[i])
  return parts.join("\n").trim()
}

function parseScalar(raw) {
  const t = String(raw ?? "").trim()
  if (!t) return ""
  if (t[0] === '"') {
    const m = /^"(?:[^"\\]|\\.)*"/.exec(t)
    if (m) {
      try {
        return JSON.parse(m[0])
      } catch {
        return m[0].slice(1, -1)
      }
    }
  }
  if (t[0] === "'") {
    const j = t.indexOf("'", 1)
    if (j > 0) return t.slice(1, j)
  }
  return t.replace(/\s+#.*$/, "").trim()
}

export function getTopLevelRaw(text, key) {
  const lines = splitLines(text)
  const headers = analyze(lines)
  const topEnd = headers.length ? headers[0].headerIndex : lines.length
  const idx = findKeyLine(lines, 0, topEnd, key)
  if (idx < 0) return null
  return rawValueOf(lines, idx)
}

export function getTopLevelValue(text, key) {
  const raw = getTopLevelRaw(text, key)
  return raw === null ? "" : parseScalar(raw)
}

export function topLevelEntries(text) {
  const out = {}
  const lines = splitLines(text)
  const headers = analyze(lines)
  const topEnd = headers.length ? headers[0].headerIndex : lines.length
  const re = /^\s*([A-Za-z0-9_.-]+)\s*=/
  for (let i = 0; i < topEnd; i++) {
    const m = re.exec(lines[i])
    if (!m) continue
    out[m[1]] = parseScalar(rawValueOf(lines, i))
  }
  return out
}

export function tableEntries(text, name) {
  const out = {}
  const lines = splitLines(text)
  const wanted = normalizeName(name)
  const sec = analyze(lines).find((h) => h.name === wanted)
  if (!sec) return out
  const re = /^\s*([A-Za-z0-9_.-]+)\s*=/
  for (let i = sec.headerIndex + 1; i < sec.end; i++) {
    const m = re.exec(lines[i])
    if (!m) continue
    out[m[1]] = parseScalar(rawValueOf(lines, i))
  }
  return out
}

export function getTableRaw(text, name) {
  const lines = splitLines(text)
  const wanted = normalizeName(name)
  const sec = analyze(lines).find((h) => h.name === wanted)
  if (!sec) return null
  const body = lines.slice(sec.headerIndex + 1, sec.end)
  while (body.length && body[body.length - 1].trim() === "") body.pop()
  return body
}

export function getKeyRawInTable(text, tableName, key) {
  const lines = splitLines(text)
  const wanted = normalizeName(tableName)
  const sec = analyze(lines).find((h) => h.name === wanted)
  if (!sec) return null
  const idx = findKeyLine(lines, sec.headerIndex + 1, sec.end, key)
  if (idx < 0) return null
  return rawValueOf(lines, idx)
}

export function setTopLevelKey(text, key, valueLiteral) {
  const lines = splitLines(text)
  const headers = analyze(lines)
  const topEnd = headers.length ? headers[0].headerIndex : lines.length
  const idx = findKeyLine(lines, 0, topEnd, key)
  if (idx >= 0) {
    const end = valueEndIndex(lines, idx)
    lines.splice(idx, end - idx + 1, `${key} = ${valueLiteral}`)
    return joinLines(lines)
  }
  let pos = topEnd
  while (pos > 0 && lines[pos - 1].trim() === "") pos--
  if (pos < lines.length) {
    lines.splice(pos, 0, `${key} = ${valueLiteral}`, "")
  } else {
    lines.splice(pos, 0, `${key} = ${valueLiteral}`)
  }
  return joinLines(lines)
}

export function setTable(text, rawHeader, bodyLines) {
  const name = normalizeName(rawHeader.replace(/^\[+|\]+$/g, ""))
  const lines = splitLines(text)
  const sec = analyze(lines).find((h) => h.name === name)
  const block = [rawHeader, ...bodyLines]
  if (sec) {
    const replacement = sec.end < lines.length ? [...block, ""] : block
    lines.splice(sec.headerIndex, sec.end - sec.headerIndex, ...replacement)
    return joinLines(lines)
  }
  if (lines.length && lines[lines.length - 1].trim() !== "") lines.push("")
  lines.push(...block)
  return joinLines(lines)
}

export function setKeyInTable(text, rawHeader, tableName, key, valueLiteral) {
  const wanted = normalizeName(tableName)
  const lines = splitLines(text)
  const sec = analyze(lines).find((h) => h.name === wanted)
  if (!sec) {
    if (lines.length && lines[lines.length - 1].trim() !== "") lines.push("")
    lines.push(rawHeader, `${key} = ${valueLiteral}`)
    return joinLines(lines)
  }
  const idx = findKeyLine(lines, sec.headerIndex + 1, sec.end, key)
  if (idx >= 0) {
    const end = valueEndIndex(lines, idx)
    lines.splice(idx, end - idx + 1, `${key} = ${valueLiteral}`)
    return joinLines(lines)
  }
  let pos = sec.end
  while (pos > sec.headerIndex + 1 && lines[pos - 1].trim() === "") pos--
  lines.splice(pos, 0, `${key} = ${valueLiteral}`)
  return joinLines(lines)
}

export function delTopLevelKey(text, key) {
  const lines = splitLines(text)
  const headers = analyze(lines)
  const topEnd = headers.length ? headers[0].headerIndex : lines.length
  const idx = findKeyLine(lines, 0, topEnd, key)
  if (idx < 0) return text
  const end = valueEndIndex(lines, idx)
  lines.splice(idx, end - idx + 1)
  return joinLines(lines)
}

export function delKeyInTable(text, tableName, key) {
  const lines = splitLines(text)
  const wanted = normalizeName(tableName)
  const sec = analyze(lines).find((h) => h.name === wanted)
  if (!sec) return text
  const idx = findKeyLine(lines, sec.headerIndex + 1, sec.end, key)
  if (idx < 0) return text
  const end = valueEndIndex(lines, idx)
  lines.splice(idx, end - idx + 1)
  return joinLines(lines)
}

// Remove every table whose normalized name starts with prefix (e.g.
// "model.magpie/" for Grok's generated model tables), keeping all others.
export function delTablesWithPrefix(text, prefix) {
  const lines = splitLines(text)
  const secs = analyze(lines).filter((h) => h.name.startsWith(prefix))
  if (!secs.length) return text
  for (let i = secs.length - 1; i >= 0; i--) {
    const s = secs[i]
    lines.splice(s.headerIndex, s.end - s.headerIndex)
  }
  return joinLines(lines)
}
