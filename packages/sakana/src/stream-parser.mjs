/**
 * Strip null-char padding (\u0000) that chat.sakana.ai appends to stream tokens
 * to mitigate side-channel attacks.
 */
export function stripNullPadding(token) {
  if (!token) return ""
  return String(token).replace(/\u0000/g, "").replace(/\\u0000/g, "")
}

/**
 * Parses NDJSON events emitted by chat.sakana.ai /api/conversation/{id}.
 */
export class SakanaStreamParser {
  constructor() {
    this.buffer = ""
    this.messageId = null
  }

  parse(chunk) {
    this.buffer += chunk
    const events = []
    let newlineIdx
    while ((newlineIdx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newlineIdx).trim()
      this.buffer = this.buffer.slice(newlineIdx + 1)
      if (!line) continue
      try {
        const parsed = JSON.parse(line)
        const evt = this.normalize(parsed)
        if (evt) events.push(evt)
      } catch {
        // Ignore partial or non-JSON keepalive padding lines
      }
    }
    return events
  }

  flush() {
    const remaining = this.buffer.trim()
    this.buffer = ""
    if (!remaining) return []
    try {
      const parsed = JSON.parse(remaining)
      const evt = this.normalize(parsed)
      return evt ? [evt] : []
    } catch {
      return []
    }
  }

  normalize(raw) {
    if (!raw || typeof raw !== "object" || !raw.type) return null

    switch (raw.type) {
      case "createdMessage":
        this.messageId = raw.messageId ?? null
        return { kind: "created", messageId: this.messageId }

      case "status":
        return {
          kind: "status",
          status: raw.status ?? "unknown",
          message: raw.message,
          statusCode: raw.statusCode,
        }

      case "stream":
        return { kind: "token", token: stripNullPadding(raw.token ?? "") }

      case "reasoning":
        if (raw.subtype === "stream") {
          return { kind: "reasoningToken", token: stripNullPadding(raw.token ?? "") }
        }
        if (raw.subtype === "status") {
          return { kind: "reasoningStatus", status: raw.status ?? "unknown" }
        }
        return null

      case "finalAnswer":
        return {
          kind: "final",
          text: stripNullPadding(raw.text ?? ""),
          interrupted: Boolean(raw.interrupted),
        }

      case "title":
        return { kind: "title", title: raw.title ?? "" }

      case "file":
        return { kind: "file", name: raw.name, sha: raw.sha, mime: raw.mime }

      case "tool":
        return {
          kind: "tool",
          subtype: raw.subtype,
          uuid: raw.uuid,
          call: raw.call,
          result: raw.result,
          message: raw.message,
        }

      case "routerMetadata":
        return {
          kind: "routerMetadata",
          route: raw.route,
          model: raw.model,
          provider: raw.provider,
        }

      default:
        return { kind: "unknown", raw }
    }
  }

  getMessageId() {
    return this.messageId
  }
}

/**
 * Streaming parser that splits <think>...</think> blocks into `reasoning` and `content`,
 * safely handling tags split across arbitrary chunk boundaries.
 */
export class ThinkTagParser {
  constructor() {
    this.buffer = ""
    this.insideThink = false
  }

  feed(chunk) {
    this.buffer += chunk
    let content = ""
    let reasoning = ""

    while (this.buffer.length > 0) {
      if (!this.insideThink) {
        const openIdx = this.findTag(this.buffer, "<think>")
        if (openIdx === -1) {
          const partialLen = this.getPartialTagLength(this.buffer, "<think>")
          if (partialLen > 0) {
            content += this.buffer.slice(0, this.buffer.length - partialLen)
            this.buffer = this.buffer.slice(this.buffer.length - partialLen)
          } else {
            content += this.buffer
            this.buffer = ""
          }
          break
        }
        content += this.buffer.slice(0, openIdx)
        this.buffer = this.buffer.slice(openIdx + "<think>".length)
        this.insideThink = true
      } else {
        const closeIdx = this.findTag(this.buffer, "</think>")
        if (closeIdx === -1) {
          const partialLen = this.getPartialTagLength(this.buffer, "</think>")
          if (partialLen > 0) {
            reasoning += this.buffer.slice(0, this.buffer.length - partialLen)
            this.buffer = this.buffer.slice(this.buffer.length - partialLen)
          } else {
            reasoning += this.buffer
            this.buffer = ""
          }
          break
        }
        reasoning += this.buffer.slice(0, closeIdx)
        this.buffer = this.buffer.slice(closeIdx + "</think>".length)
        this.insideThink = false
      }
    }

    return { content, reasoning }
  }

  flush() {
    const remaining = this.buffer
    this.buffer = ""
    if (!remaining) return { content: "", reasoning: "" }
    if (this.insideThink) {
      this.insideThink = false
      return { content: "", reasoning: remaining }
    }
    return { content: remaining, reasoning: "" }
  }

  findTag(text, tag) {
    return text.toLowerCase().indexOf(tag.toLowerCase())
  }

  getPartialTagLength(text, tag) {
    const lower = text.toLowerCase()
    const tagLower = tag.toLowerCase()
    for (let i = Math.min(tagLower.length - 1, lower.length); i >= 1; i--) {
      if (lower.endsWith(tagLower.slice(0, i))) return i
    }
    return 0
  }
}
