import { createHash } from "node:crypto"
import { isAbsolute } from "node:path"
import { Refusal, badRequest, shapeRefusal } from "./refusal.mjs"
import { sniffText, unreadableNote } from "./documents.mjs"

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const named = (value) => typeof value === "string" && !!value.trim()
const mediaTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/tiff", "image/svg+xml",
  "video/mp4", "video/quicktime", "video/webm", "video/x-msvideo"])
const aliases = new Map(Object.entries({ "image/jpg": "image/jpeg", "image/tif": "image/tiff", "video/avi": "video/x-msvideo",
  "video/msvideo": "video/x-msvideo", "video/mov": "video/quicktime" }))
const PDF_START = Buffer.from("%PDF-", "ascii")
const ZIP_START = Buffer.from([0x50, 0x4b, 0x03, 0x04])
const OLE_START = Buffer.from("d0cf11e0a1b11ae1", "hex")
const historyPdf = "[PDF attachment from an earlier message — not readable in this turn; ask the user to attach it again if needed]"

function frozenTree(value) {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) frozenTree(item)
    Object.freeze(value)
  }
  return value
}

function blocksOf(content) {
  if (typeof content === "string") return [{ type: "text", text: content }]
  if (!Array.isArray(content)) throw badRequest("content must be a string or an array of blocks")
  return content
}

function textOf(block) {
  if (block?.type !== "text" || typeof block.text !== "string") throw badRequest("expected a text block with string text")
  return block.text
}

function base64Bytes(data) {
  if (typeof data !== "string" || !data || data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(data)) {
    throw badRequest("expected nonempty, padded base64 data")
  }
  const bytes = Buffer.from(data, "base64")
  if (bytes.toString("base64") !== data) throw badRequest("invalid base64 data")
  return bytes
}

// Files that are never text, whatever their declared media type says.
function headerKind(bytes) {
  if (bytes.subarray(0, PDF_START.length).equals(PDF_START)) return "pdf"
  if (bytes.subarray(0, ZIP_START.length).equals(ZIP_START)) return "binary"
  if (bytes.subarray(0, OLE_START.length).equals(OLE_START)) return "binary"
  return null
}

function titleOf(block) {
  if (block.title !== undefined && typeof block.title !== "string") throw badRequest("invalid attachment title")
  return block.title
}

function noteOf(block, path, { mime, reason, ref, sha256 }) {
  const title = titleOf(block)
  const digest = sha256 ?? createHash("sha256").update(JSON.stringify([block.source?.type ?? null, ref ?? null, title ?? null])).digest("hex")
  const note = unreadableNote({ reason, mediaType: mime, name: title, url: ref, inToolResult: path.length > 2 })
  return Object.freeze({ id: "a" + path.join("."), kind: "note", mime, sha256: digest, note, path: Object.freeze(path),
    ...(title === undefined ? {} : { title }) })
}

function assetOf(block, path) {
  const src = block.source
  if (!object(src)) throw badRequest("missing asset source")
  const document = block.type === "document"
  const textual = document && (src.type === "text" || src.type === "content")
  const declared = src.media_type ?? src.mime
  if (declared !== undefined && typeof declared !== "string") throw badRequest("invalid media_type")
  const type = String(declared ?? (textual ? "text/plain" : "")).split(";")[0].trim().toLowerCase()
  const mime = aliases.get(type) ?? type
  if (["url", "file", "file_id"].includes(src.type)) {
    const ref = typeof src.url === "string" ? src.url : typeof src.file_id === "string" ? src.file_id : typeof src.id === "string" ? src.id : ""
    return noteOf(block, path, { mime, reason: src.type === "url" ? "url" : "file_id", ref })
  }
  let text, bytes, header
  if (textual) {
    if (mime === "application/pdf") throw badRequest("PDF documents require a base64 source")
    if (src.type === "text") {
      if (typeof src.data !== "string") throw badRequest("invalid text document data")
      text = src.data
    } else {
      text = blocksOf(src.content).map(textOf).join("\n")
    }
  } else if (src.type === "base64") {
    bytes = base64Bytes(src.data)
    if (document) header = headerKind(bytes)
    if (!document && block.type === "image" && (!mediaTypes.has(mime) || !mime.startsWith("image/"))) {
      const sha256 = createHash("sha256").update(bytes).digest("hex")
      return noteOf(block, path, { mime, reason: "image_type", sha256 })
    }
  } else {
    throw badRequest("unknown source type for " + block.type)
  }
  if (document && bytes && header === null && mime !== "application/pdf") text = sniffText(bytes)
  const kind = document ? (mime === "application/pdf" || header === "pdf" ? "pdf" : typeof text === "string" ? "text" : "binary") : block.type
  if (!document && (!mediaTypes.has(mime) || !mime.startsWith(kind + "/"))) {
    throw shapeRefusal("unsupported " + kind + " media type: " + mime)
  }
  const title = titleOf(block)
  const sha256 = createHash("sha256").update(kind === "text" ? text : bytes).digest("hex")
  return Object.freeze({ id: "a" + path.join("."), kind, mime, sha256, path: Object.freeze(path),
    ...(kind === "text" ? { text } : { bytes }), ...(title === undefined ? {} : { title }) })
}

function controlsOf(body) {
  const choice = body.tool_choice === undefined ? { type: "auto" } : body.tool_choice
  if (!object(choice) || !["none", "auto", "any", "tool"].includes(choice.type)) throw badRequest("invalid tool_choice")
  if (choice.type === "tool" && !named(choice.name)) throw badRequest("tool_choice needs a tool name")
  if (choice.disable_parallel_tool_use !== undefined && typeof choice.disable_parallel_tool_use !== "boolean") throw badRequest("invalid disable_parallel_tool_use")
  if (body.stream !== undefined && typeof body.stream !== "boolean") throw badRequest("invalid stream flag")
  if (body.max_tokens !== undefined && !(Number.isSafeInteger(body.max_tokens) && body.max_tokens > 0)) throw badRequest("invalid max_tokens")
  const controls = {
    stream: body.stream ?? false,
    toolChoice: choice.type === "tool" ? { type: "tool", name: choice.name } : { type: choice.type },
    parallel: choice.disable_parallel_tool_use !== true,
    stopSequences: [],
  }
  if (body.max_tokens !== undefined) controls.maxTokens = body.max_tokens
  if (body.thinking !== undefined) {
    const thinking = body.thinking
    if (!object(thinking) || !["disabled", "adaptive", "enabled"].includes(thinking.type)) throw badRequest("invalid thinking configuration")
    controls.thinking = { type: thinking.type }
    if (thinking.budget_tokens !== undefined) {
      if (!Number.isSafeInteger(thinking.budget_tokens) || thinking.budget_tokens < 1) throw badRequest("invalid thinking budget_tokens")
      controls.thinking.budget = thinking.budget_tokens
    }
  }
  if (body.output_config !== undefined && !object(body.output_config)) throw badRequest("invalid output_config")
  if (body.output_config?.effort !== undefined) {
    if (!named(body.output_config.effort)) throw badRequest("invalid output effort")
    controls.effort = body.output_config.effort
  }
  if (body.output_config?.format !== undefined) {
    if (!object(body.output_config.format)) throw badRequest("output_config.format must be an object")
    controls.format = structuredClone(body.output_config.format)
  }
  if (body.stop_sequences !== undefined) {
    if (!Array.isArray(body.stop_sequences) || body.stop_sequences.length > 8) throw badRequest("stop_sequences must be an array of at most 8 strings")
    for (const sequence of body.stop_sequences) {
      if (typeof sequence !== "string" || sequence.length < 1 || sequence.length > 200) {
        throw badRequest("each stop sequence must be a string of 1 to 200 characters")
      }
    }
    controls.stopSequences = [...body.stop_sequences]
  }
  if (body.safeguards != null) throw shapeRefusal("safeguards are not supported")
  return controls
}

export function decodeMessages(body) {
  if (!object(body) || !named(body.model) || !Array.isArray(body.messages) || !body.messages.length) throw badRequest("expected a model and nonempty messages")
  const system = body.system === undefined ? "" : blocksOf(body.system).map(textOf).join("\n\n")
  const controls = controlsOf(body)
  const tools = body.tools === undefined ? [] : body.tools
  if (!Array.isArray(tools)) throw badRequest("tools must be an array")
  for (const tool of tools) if (!object(tool)) throw badRequest("invalid tool declaration")
  const assets = new Map()
  const calls = new Set()
  const pending = new Set()
  const turns = []
  let newUserTurn = null
  let readablePdfIds = []

  const decodeBlock = (block, role, path, nested = false) => {
    if (block?.type === "text") return { type: "text", text: textOf(block) }
    if (block?.type === "audio") throw shapeRefusal("audio input is not supported")
    if (nested && block?.type === "video") throw shapeRefusal("tool_result supports only text, images and documents")
    if (["image", "document", "video"].includes(block?.type) && role === "user") {
      const asset = assetOf(block, path)
      assets.set(asset.id, asset)
      return { type: "asset", ref: asset.id }
    }
    if (!nested && role === "assistant") {
      if (block?.type === "tool_use") {
        if (!named(block.id) || calls.has(block.id)) throw badRequest("empty or duplicate tool_use ID")
        if (!named(block.name) || !object(block.input)) throw badRequest("tool_use requires a name and an input object")
        calls.add(block.id)
        pending.add(block.id)
        return { type: "tool_use", id: block.id, name: block.name, input: structuredClone(block.input) }
      }
      if (block?.type === "thinking" || block?.type === "redacted_thinking") {
        const redacted = block.type === "redacted_thinking"
        if (typeof (redacted ? block.data : block.thinking) !== "string") throw badRequest("invalid thinking block")
        if (block.signature !== undefined && typeof block.signature !== "string") throw badRequest("invalid thinking signature")
        return { type: "thinking", meta: { redacted, ...(block.signature === undefined ? {} : { signature: block.signature }) } }
      }
    }
    if (!nested && role === "user" && block?.type === "tool_result") {
      if (!pending.delete(block.tool_use_id)) throw badRequest("orphan or duplicate tool_result")
      if (block.is_error !== undefined && typeof block.is_error !== "boolean") throw badRequest("invalid tool_result is_error")
      const content = blocksOf(block.content === undefined ? [] : block.content)
        .map((part, index) => decodeBlock(part, role, [...path, index], true))
      return { type: "tool_result", toolUseId: block.tool_use_id, isError: block.is_error === true, content }
    }
    throw badRequest("unknown or misplaced content block: " + block?.type)
  }

  for (const message of body.messages) {
    const role = message?.role
    if (role !== "user" && role !== "assistant") throw badRequest("invalid message role")
    let turn = turns.at(-1)
    if (turn?.role !== role) {
      if (role === "assistant") pending.clear()
      turn = { role, blocks: [] }
      turns.push(turn)
    }
    const turnIndex = turns.length - 1
    if (role === "user") {
      newUserTurn = turnIndex
      // Merging adjacent messages must not renew an earlier message's file grant.
      readablePdfIds = []
    }
    for (const raw of blocksOf(message.content)) {
      const block = decodeBlock(raw, role, [turnIndex, turn.blocks.length])
      turn.blocks.push(block)
      // A PDF in the latest user message is readable, whether it sits at the
      // top level or inside that message's tool_result.
      const grant = (part) => {
        if (part.type === "asset" && assets.get(part.ref)?.kind === "pdf") readablePdfIds.push(part.ref)
        else if (part.type === "tool_result") part.content.forEach(grant)
      }
      if (role === "user") grant(block)
    }
  }
  return { model: body.model, system, turns: frozenTree(turns), tools, controls, assets, newUserTurn, readablePdfIds }
}

function chatContent(parts) {
  return parts.length === 1 && parts[0].type === "text" ? parts[0].text : parts
}

export function legacyView(decoded, rendered) {
  const messages = decoded.system ? [{ role: "system", content: decoded.system }] : []
  const partsOf = (block) => {
    if (block.type === "text") return [{ type: "text", text: block.text }]
    const asset = decoded.assets.get(block.ref)
    if (asset.kind === "image" || asset.kind === "video") {
      const type = asset.kind + "_url"
      return [{ type, [type]: { url: "data:" + asset.mime + ";base64," + asset.bytes.toString("base64") } }]
    }
    const result = rendered.get(asset.id)
    if (["text", "binary", "note"].includes(asset.kind) && typeof result?.inline === "string") {
      const parts = [{ type: "text", text: result.inline }]
      for (const image of result.images ?? []) {
        parts.push({ type: "image_url", image_url: { url: "data:" + image.mime + ";base64," + Buffer.from(image.bytes).toString("base64") } })
      }
      return parts
    }
    if (asset.kind === "pdf") {
      if (result?.identityOnly === true) return [{ type: "text", text: historyPdf }]
      if (typeof result?.readable === "string" && isAbsolute(result.readable)) return [{ type: "text", text: "[PDF attachment: " + result.readable + "]" }]
    }
    throw new Refusal(500, "missing or invalid rendered attachment: " + asset.id)
  }
  for (const { role, blocks } of decoded.turns) {
    let parts = []
    let calls = []
    const flush = () => {
      if (parts.length || calls.length) messages.push({ role, content: parts.length ? chatContent(parts) : "", ...(calls.length ? { tool_calls: calls } : {}) })
      parts = []
      calls = []
    }
    for (const block of blocks) {
      if (block.type === "thinking") continue
      if (block.type === "tool_use") {
        calls.push({ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input) } })
      } else if (block.type === "tool_result") {
        flush()
        messages.push({ role: "tool", tool_call_id: block.toolUseId, is_error: block.isError, content: chatContent(block.content.flatMap(partsOf)) })
      } else {
        if (calls.length) flush()
        parts.push(...partsOf(block))
      }
    }
    flush()
  }
  return messages
}
