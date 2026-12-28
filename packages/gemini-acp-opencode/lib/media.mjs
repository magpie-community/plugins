import { Buffer } from "node:buffer"
import { TextDecoder } from "node:util"
import { BridgeError } from "./anthropic.mjs"

const TEXT_TYPES = /^(?:text\/[\w.+-]+|application\/(?:[\w.+-]+\+)?(?:json|xml))$/

function decodeBase64Text(data) {
  if (typeof data !== "string") return null
  const base64 = data.replace(/\s/g, "")
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/.test(base64)) return null
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(base64, "base64"))
  } catch {
    return null
  }
}

function mediaTypeOf(src) {
  return String(src?.media_type || "").toLowerCase().split(";")[0].trim()
}

function titleOf(block) {
  return typeof block.title === "string" && block.title.trim() ? block.title.trim() : ""
}

export function documentText(block, { inToolResult = false } = {}) {
  if (block?.type !== "document") return ""
  const title = titleOf(block)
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
  } else if (src?.type === "url" && typeof src.url === "string" && /^https?:\/\//i.test(src.url.trim())) {
    const url = src.url.trim()
    return `[document${title ? ": " + title : ""} at ${url}; its content is not attached here. Fetch the URL with a tool to read it.]`
  }
  if (text !== null) return title ? `[document: ${title}]\n${text}\n[end of document]` : text
  if (inToolResult && src?.type === "base64") {
    const kind = mediaTypeOf(src) === "application/pdf" ? "a PDF" : `a ${mediaTypeOf(src) || "binary"} file`
    return `[document${title ? ": " + title : ""}: ${kind} that could not be attached here. Extract its text with a tool (pdftotext, say) to read it.]`
  }
  return null
}

// documentRefusal says what was turned away and what the user can do.
export function documentRefusal(block) {
  const src = block?.source
  if (src?.type === "file") {
    return {
      what: "a document sent as a Files API file_id",
      hint: "send the document inline as text or base64-encoded text",
    }
  }
  if (src?.type === "url") {
    return { what: "a document URL other than http(s)", hint: "send an http(s) URL, or the document's text" }
  }
  const type = mediaTypeOf(src)
  return {
    what: `a ${type === "application/pdf" ? "PDF" : (type || "binary") + " file"} attached as a document`,
    hint: "Paste the document's text or let the agent read the file with a tool",
  }
}
// Gemini takes, or null. WebP is RIFF....WEBP; the others are their file
// signatures. Only the head is decoded.
export function imageTypeOf(data) {
  const buf = typeof data === "string" ? Buffer.from(data.slice(0, 16), "base64") : data
  if (!buf || buf.length < 4) return null
  if (buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return "image/png"
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg"
  if (buf.length >= 6 &&
    buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) return "image/gif"
  if (buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return "image/webp"
  return null
}

// hasImageSignature is the data's magic bytes matching the type it was sent as.
export function hasImageSignature(buf, mimeType) {
  return !!mimeType && imageTypeOf(buf) === mimeType
}

export function validateImageBlock(block, { inToolResult = false } = {}) {
  const source = block?.source
  const data = source?.data
  let reason = "unsupported image source"
  if (source?.type === "url") {
    if (typeof source.url === "string" && /^https?:\/\//i.test(source.url.trim())) {
      return { ok: true, part: { type: "text", text: `[Image URL: ${source.url.trim()}]` } }
    }
    reason = "expected an HTTP(S) image URL"
  } else if (source?.type === "base64") {
    const valid = typeof data === "string" && data.length > 0 && data.length % 4 === 0 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(data)
    const mimeType = valid ? imageTypeOf(data) : null
    if (mimeType) return { ok: true, part: { type: "image", data, mimeType } }
    reason = valid ? "unrecognized image signature" : "invalid base64 image data"
  }
  if (inToolResult) {
    return { ok: true, part: { type: "text", text: `[tool returned an image that could not be read (${reason})]` } }
  }
  throw new BridgeError(400, `google-ai-plan: ${reason}`, "invalid_image", { noRetry: true })
}

export function searchResultText(block) {
  if (block?.type !== "search_result") return ""
  const heading = [block.title, block.source].filter((value) => typeof value === "string" && value).join(" ? ")
  const text = typeof block.content === "string" ? block.content :
    Array.isArray(block.content) ? block.content.filter((part) => part?.type === "text").map((part) => part.text).join("\n") : ""
  return [heading ? `[Search result: ${heading}]` : "[Search result]", text].filter(Boolean).join("\n")
}

export function toolReferenceText(block) {
  return typeof block.tool_name === "string" ? `[Tool reference: ${block.tool_name}]` : ""
}

export function requireDocumentText(block) {
  const text = documentText(block)
  if (text !== null) return text
  const { what, hint } = documentRefusal(block)
  throw new BridgeError(400, `google-ai-plan: cannot carry ${what}. ${hint}`, "unsupported_document", { noRetry: true })
}
