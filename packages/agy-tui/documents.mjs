import { Buffer } from "node:buffer"
import { TextDecoder } from "node:util"

const TEXT_TYPES = /^(?:text\/[\w.+-]+|application\/(?:[\w.+-]+\+)?(?:json|xml))$/
const MAX_TEXT_CHARS = 2_000_000
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g
const BINARY_CONTROL = /[\u0001-\u0008\u000E-\u001A\u001C-\u001F\u007F]/
const PDF_START = Buffer.from("%PDF-", "ascii")
// magpie's gateway marker for a file it could not carry (internal/gateway
// attachmentText): "[attachment <media type>]" or "[attachment <media type>: <url>]".
const ATTACHMENT_MARK_SOURCE = "\\[attachment ([^\\]\\s:]+)(?::([^\\]]*))?\\]"
export const ATTACHMENT_MARK = new RegExp(ATTACHMENT_MARK_SOURCE, "g")
const ATTACHMENT_ONE = new RegExp(ATTACHMENT_MARK_SOURCE)

function decodeBase64Text(data) {
  if (typeof data !== "string") return null
  const compact = data.replace(/\s+/g, "")
  if (!compact || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null
  const bytes = Buffer.from(compact, "base64")
  if (bytes.toString("base64") !== compact) return null
  if (bytes.subarray(0, PDF_START.length).equals(PDF_START)) return null
  return sniffText(bytes)
}

// Strict UTF-8, or UTF-16 with a byte-order mark, without NUL characters and
// inside the text budget. Anything else stays bytes.
export function sniffText(bytes) {
  if (!Buffer.isBuffer(bytes)) return null
  let text
  try {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      text = new TextDecoder("utf-16le", { fatal: true }).decode(bytes.subarray(2))
    } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      text = new TextDecoder("utf-16be", { fatal: true }).decode(bytes.subarray(2))
    } else {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    }
  } catch {
    return null
  }
  if (text.includes("\u0000") || BINARY_CONTROL.test(text) || text.length > MAX_TEXT_CHARS) return null
  return text
}

function mediaTypeOf(value) {
  return String(value?.media_type ?? value?.mime ?? "").toLowerCase().split(";")[0].trim()
}

function titleOf(block) {
  return typeof block?.title === "string" && block.title.trim() ? block.title.trim() : ""
}

function framed(text, title) {
  return title ? `[document: ${title}]\n${text}\n[end of document]` : text
}

// A decoded text asset, or an Anthropic document block, as plain text for the
// prompt. Binary documents, URL/file sources and undecodable text are left to
// documentRefusal: this route does not turn them into notes the model may act on.
export function documentText(block) {
  if (block?.kind === "text") {
    return typeof block.text === "string" ? framed(block.text, titleOf(block)) : null
  }
  if (block?.type !== "document") return ""
  const src = block.source
  let text = null
  if (src?.type === "text" && typeof src.data === "string") {
    text = src.data
  } else if (src?.type === "content") {
    if (typeof src.content === "string") {
      text = src.content
    } else if (Array.isArray(src.content) && src.content.every((part) => part?.type === "text" && typeof part.text === "string")) {
      text = src.content.map((part) => part.text).join("\n")
    }
  } else if (src?.type === "base64" && TEXT_TYPES.test(mediaTypeOf(src))) {
    text = decodeBase64Text(src.data)
  }
  return text === null ? null : framed(text, titleOf(block))
}

// What was turned away and what can be sent instead. Unlike agy-cli's helper,
// URLs and binary tool results are refusals here, not instructions to fetch or
// extract the file elsewhere.
export function documentRefusal(block) {
  const src = block?.source
  const type = mediaTypeOf(src ?? block)
  if (src?.type === "file" || src?.type === "file_id") {
    return {
      what: "a document sent as a Files API file_id",
      hint: "send the document inline, as text or base64",
    }
  }
  if (src?.type === "url" || (typeof src?.url === "string" && !src.data)) {
    return {
      what: "a document URL",
      hint: "send the document inline; this route does not fetch URLs",
    }
  }
  if (type === "application/pdf") {
    return {
      what: "a PDF attached as a document",
      hint: "send the PDF inline as base64; only a PDF in the latest user message can be opened this turn",
    }
  }
  if (TEXT_TYPES.test(type)) {
    return {
      what: `a ${type || "text"} document that is not valid UTF-8 text`,
      hint: "send the document's plain UTF-8 text inline",
    }
  }
  return {
    what: `a ${type || "binary"} file attached as a document`,
    hint: "send the document's text inline; other binary document formats are not supported",
  }
}

function cleanName(value, limit) {
  if (typeof value !== "string") return ""
  const text = value.replace(CONTROL, " ").replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim()
  return text.length > limit ? text.slice(0, limit) : text
}

function typeLabel(mediaType) {
  const type = cleanName(mediaType, 120).toLowerCase()
  if (!type) return "a file"
  if (type === "application/pdf") return "a PDF"
  if (type.startsWith("audio/")) return `audio (${type})`
  if (type.startsWith("image/")) return `an image of type ${type}`
  if (type.startsWith("video/")) return `a video of type ${type}`
  return `a file of type ${type}`
}

// One fixed English sentence for a file the model cannot see, naming what
// was attached and where it could be read instead. Names and URLs are
// stripped of control characters and square brackets so the note can never
// break its own "[...]" shape.
export function unreadableNote({ reason, mediaType, name, url, inToolResult = false } = {}) {
  const type = typeLabel(mediaType)
  const said = cleanName(name, 120)
  const link = cleanName(url, 300)
  const what = said ? `${type} "${said}"` : type
  const who = inToolResult ? "The tool's result contained" : "The user attached"
  if (reason === "binary") {
    return `[${who} ${what}, but it is binary data this route cannot read. If it is in the workspace, read it with your tools; otherwise ask the user to paste its text or give its path.]`
  }
  if (reason === "url") {
    return `[${who} ${what}${link ? ` at ${link}` : ""}, but this route does not download URLs. Ask the user to attach the file inline or paste its text.]`
  }
  if (reason === "file_id") {
    return `[${who} ${what}${link ? ` with file ID ${link}` : ""}, but this route cannot open Files API file IDs. Ask the user to attach the file inline or paste its text.]`
  }
  if (reason === "image_type") {
    return `[${who} ${what}, but this route cannot send that image type to the model. Ask the user to convert it to PNG, JPEG, GIF, WebP, BMP or TIFF and attach it again.]`
  }
  if (reason === "office_error") {
    return `[${who} ${what}, but it could not be read as an Office document. If it is in the workspace, read it with your tools; otherwise ask the user to paste its text or give its path.]`
  }
  if (reason === "legacy") {
    return `[${who} ${what}, but it is a legacy Office format this route cannot read. Ask the user to save it as .docx, .xlsx or .pptx and attach it again.]`
  }
  if (reason === "encrypted") {
    return `[${who} ${what}, but it is encrypted and this route cannot read it. Ask the user to remove the password, save it as .docx, .xlsx or .pptx, and attach it again.]`
  }
  if (reason === "too_large") {
    return `[${who} ${what}, but it is larger than this route can read. If it is in the workspace, read it with your tools; otherwise ask the user to split it or give its path.]`
  }
  return `[${who} ${what}, but its content did not reach this session. If it is in the workspace, read it with your tools; otherwise ask the user to paste it or give its path.]`
}

// Text of a magpie "[attachment <type>]" or "[attachment <type>: <url>]"
// marker, as the note that replaces it in the prompt.
export function attachmentNoteOf(markText) {
  const match = ATTACHMENT_ONE.exec(String(markText ?? ""))
  if (!match) return unreadableNote({ reason: "dropped" })
  return unreadableNote({ reason: "dropped", mediaType: match[1], name: match[2] })
}
