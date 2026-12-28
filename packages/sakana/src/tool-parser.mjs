import crypto from "node:crypto"

const KNOWN_OPEN_TAGS = ["tool_call"]
const MAX_OPEN_TAG_BUFFER = 4096

/**
 * Robust JSON parser that tolerates smart quotes, trailing commas, and trailing garbage.
 */
export function parseJsonLoose(input) {
  if (typeof input !== "string") return undefined
  const trimmed = input.trim()
  if (!trimmed) return undefined

  try {
    return JSON.parse(trimmed)
  } catch {
    // continue
  }

  const fixed = trimmed
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,(\s*[}\]])/g, "$1")

  try {
    return JSON.parse(fixed)
  } catch {
    // continue
  }

  let depth = 0
  let inString = false
  let escape = false
  let lastValidEnd = -1
  for (let i = 0; i < fixed.length; i++) {
    const c = fixed[i]
    if (escape) {
      escape = false
      continue
    }
    if (c === "\\" && inString) {
      escape = true
      continue
    }
    if (c === '"') {
      inString = !inString
      continue
    }
    if (inString) continue
    if (c === "{" || c === "[") depth++
    if (c === "}" || c === "]") {
      depth--
      if (depth === 0) lastValidEnd = i
    }
  }
  if (lastValidEnd >= 0) {
    try {
      return JSON.parse(fixed.slice(0, lastValidEnd + 1))
    } catch {
      // give up
    }
  }

  return undefined
}

function decodeXmlEntities(value) {
  return String(value)
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
}

function unescapeDoubleEscaped(content) {
  const trimmed = content.trim()
  if (!trimmed) return content
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[") && !trimmed.startsWith("<")) {
    return content
  }
  const firstQuote = trimmed.indexOf('"')
  if (firstQuote === -1) return content
  const firstEscaped = trimmed.indexOf('\\"')
  if (firstEscaped !== -1 && firstEscaped < firstQuote) {
    return content.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
  }
  return content
}

function coerceParameterValue(rawValue) {
  const value = decodeXmlEntities(rawValue.trim())
  if (value === "true") return true
  if (value === "false") return false
  if (value === "null") return null
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value)
  if ((value.startsWith("{") && value.endsWith("}")) || (value.startsWith("[") && value.endsWith("]"))) {
    try {
      return JSON.parse(value)
    } catch {
      // keep as string
    }
  }
  return value
}

function splitTopLevelJsonValues(input) {
  const values = []
  let start = -1
  let braceDepth = 0
  let bracketDepth = 0
  let inString = false
  let escaped = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === "\\" && inString) {
      escaped = true
      continue
    }
    if (ch === '"') {
      inString = !inString
      continue
    }
    if (inString) continue

    if ((ch === "{" || ch === "[") && braceDepth === 0 && bracketDepth === 0) {
      start = i
    }
    if (ch === "{") braceDepth++
    if (ch === "}") braceDepth--
    if (ch === "[") bracketDepth++
    if (ch === "]") bracketDepth--

    if (start !== -1 && braceDepth === 0 && bracketDepth === 0 && (ch === "}" || ch === "]")) {
      values.push(input.slice(start, i + 1))
      start = -1
    }
  }
  return values
}

function normalizeToolCallObject(parsed) {
  if (!parsed || typeof parsed !== "object") return null
  if (parsed.type === "function" && parsed.function) {
    return {
      id: parsed.id,
      name: parsed.function.name,
      arguments: parsed.function.arguments ?? parsed.arguments ?? {},
    }
  }
  return parsed
}

function parseXmlParameters(openTag, block, tools) {
  const attrName = `${openTag}\n${block}`.match(/<tool_call\b[^>]*\bname\s*=\s*["']([^"']+)["']/i)?.[1] || ""
  const tagName = block.match(/<name>([\s\S]*?)<\/name>/i)?.[1]?.trim() || ""
  const fnTag = block.match(/<function\s*=\s*["']?([^"'>\s]+)["']?\s*>/i)?.[1] || ""

  const args = {}
  const paramRe = /<parameter\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/parameter>/gi
  let match
  while ((match = paramRe.exec(block)) !== null) {
    args[match[1]] = coerceParameterValue(match[2])
  }

  let name = decodeXmlEntities(attrName || tagName || fnTag)
  if (!name && Object.keys(args).length > 0 && Array.isArray(tools)) {
    const argKeys = Object.keys(args)
    const matches = tools.filter((t) => {
      const fn = t?.type === "function" ? t.function || t : t?.function
      const props = fn?.parameters?.properties || {}
      return argKeys.every((k) => Object.prototype.hasOwnProperty.call(props, k))
    })
    if (matches.length === 1) {
      const fn = matches[0]?.type === "function" ? matches[0].function || matches[0] : matches[0]?.function
      name = fn?.name || ""
    }
  }

  if (!name) return null
  const attrId = openTag.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1]
  return {
    id: attrId || `call_${crypto.randomBytes(8).toString("hex")}`,
    name,
    arguments: args,
  }
}

function parseToolCallBlock(openTag, rawInner, tools) {
  const inner = unescapeDoubleEscaped(rawInner.trim())
  if (!inner) return []

  const results = []
  const jsonChunks = splitTopLevelJsonValues(inner)
  for (const chunk of jsonChunks) {
    const parsed = parseJsonLoose(chunk)
    const items = Array.isArray(parsed) ? parsed : parsed ? [parsed] : []
    for (const item of items) {
      const norm = normalizeToolCallObject(item)
      if (!norm || typeof norm.name !== "string" || !norm.name.trim()) continue
      let args = norm.arguments ?? norm.parameters ?? {}
      if (typeof args === "string") {
        const parsedArgs = parseJsonLoose(args)
        args = parsedArgs && typeof parsedArgs === "object" ? parsedArgs : {}
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        args = {}
      }
      const attrId = openTag.match(/\bid\s*=\s*["']([^"']+)["']/i)?.[1]
      results.push({
        id: norm.id || attrId || `call_${crypto.randomBytes(8).toString("hex")}`,
        name: norm.name.trim(),
        arguments: args,
      })
    }
  }

  if (results.length > 0) return results

  const xmlCall = parseXmlParameters(openTag, inner, tools)
  return xmlCall ? [xmlCall] : []
}

/**
 * Check whether a trailing `<...` (without closing `>`) can still become a known opening tag.
 * Plain comparisons like `a < b` return false immediately so they are flushed right away.
 */
function canBeOpeningTag(tailAfterLt) {
  if (tailAfterLt.length > MAX_OPEN_TAG_BUFFER) return false
  const nameMatch = /^[A-Za-z_]*/.exec(tailAfterLt)
  const name = (nameMatch?.[0] || "").toLowerCase()
  const rest = tailAfterLt.slice(name.length)
  if (rest === "") {
    return KNOWN_OPEN_TAGS.some((t) => t.startsWith(name))
  }
  return /^\s/.test(rest) && KNOWN_OPEN_TAGS.includes(name)
}

/**
 * Streaming parser for `<tool_call>...</tool_call>` blocks.
 * Handles opening/closing tags split across arbitrary chunk boundaries without
 * falsely holding back normal `<` characters like `a < b`.
 */
export class StreamingToolParser {
  constructor(tools = []) {
    this.tools = Array.isArray(tools) ? tools : []
    this.buffer = ""
    this.insideTool = false
    this.currentOpenTag = ""
  }

  feed(chunk) {
    this.buffer += chunk
    let text = ""
    const toolCalls = []

    while (this.buffer.length > 0) {
      if (!this.insideTool) {
        const openMatch = /<tool_call\b[^>]*>/i.exec(this.buffer)
        if (openMatch) {
          text += this.buffer.slice(0, openMatch.index)
          this.currentOpenTag = openMatch[0]
          this.buffer = this.buffer.slice(openMatch.index + openMatch[0].length)
          this.insideTool = true
          continue
        }

        const lastLt = this.buffer.lastIndexOf("<")
        if (lastLt !== -1) {
          const tail = this.buffer.slice(lastLt + 1)
          if (!tail.includes(">") && canBeOpeningTag(tail)) {
            text += this.buffer.slice(0, lastLt)
            this.buffer = this.buffer.slice(lastLt)
            break
          }
        }

        text += this.buffer
        this.buffer = ""
        break
      } else {
        const closeMatch = /<\/tool_call\s*>|<\/tool\s*>/i.exec(this.buffer)
        if (!closeMatch) {
          break
        }
        const inner = this.buffer.slice(0, closeMatch.index)
        this.buffer = this.buffer.slice(closeMatch.index + closeMatch[0].length)
        const parsed = parseToolCallBlock(this.currentOpenTag, inner, this.tools)
        if (parsed.length > 0) {
          toolCalls.push(...parsed)
        } else {
          text += `${this.currentOpenTag}${inner}${closeMatch[0]}`
        }
        this.insideTool = false
        this.currentOpenTag = ""
      }
    }

    return { text, toolCalls }
  }

  flush() {
    let text = ""
    const toolCalls = []

    if (this.insideTool) {
      const parsed = parseToolCallBlock(this.currentOpenTag, this.buffer, this.tools)
      if (parsed.length > 0) {
        toolCalls.push(...parsed)
      } else {
        text = `${this.currentOpenTag}${this.buffer}`
      }
      this.insideTool = false
      this.currentOpenTag = ""
      this.buffer = ""
    } else if (this.buffer) {
      text = this.buffer
      this.buffer = ""
    }

    return { text, toolCalls }
  }
}
