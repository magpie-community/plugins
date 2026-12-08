import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { Refusal, shapeRefusal } from "./refusal.mjs"
import { documentText, unreadableNote } from "./documents.mjs"
import { IMAGE_LIMIT_DEFAULTS, OFFICE_LIMITS, OfficeError, officeKindOf, officeToText } from "./office.mjs"

// Copied from index.mjs:351-358: the extensions agy 1.5.19 attaches from a
// pasted path, and its 10 MB image / 50 MB video limits.
export const MEDIA_TYPES = Object.freeze({
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp", "image/tiff": "tiff", "image/svg+xml": "svg",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-msvideo": "avi",
})
const SAME_TYPE = Object.freeze({
  "image/jpg": "image/jpeg", "image/tif": "image/tiff", "video/avi": "video/x-msvideo",
  "video/msvideo": "video/x-msvideo", "video/mov": "video/quicktime",
})
const MB = 1024 * 1024
export const MAX_IMAGE_BYTES = 10 * MB
export const MAX_VIDEO_BYTES = 50 * MB

// Copied from index.mjs:689: agy folds a longer paste into a placeholder.
// index.mjs sends more than this many files as several pastes; it has no
// separate total-file cap, so neither does staging.
export const PASTE_LINES = 20

const SHA256 = /^[a-f0-9]{64}$/
const HEX_PREFIX = 16

function isDirectory(file) {
  try {
    return fs.statSync(file).isDirectory()
  } catch {
    return false
  }
}

function checkedWorkspace(ws) {
  if (typeof ws !== "string" || !path.isAbsolute(ws)) {
    throw new Refusal(500, "the turn workspace must be an absolute path")
  }
  if (!isDirectory(ws)) throw new Refusal(500, "the turn workspace is missing or is not a directory")
  return ws
}

function readableSet(readableIds) {
  if (readableIds instanceof Set) return readableIds
  if (Array.isArray(readableIds)) return new Set(readableIds)
  throw new Refusal(500, "the readable attachment IDs are not a set or array")
}

function checkedLimits(limits) {
  const imageBytes = limits?.imageBytes ?? MAX_IMAGE_BYTES
  const videoBytes = limits?.videoBytes ?? MAX_VIDEO_BYTES
  if (!Number.isSafeInteger(imageBytes) || imageBytes < 1 || !Number.isSafeInteger(videoBytes) || videoBytes < 1) {
    throw new Refusal(500, "invalid attachment size limits")
  }
  const count = (value, fallback) => {
    const limit = value ?? fallback
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > 900) throw new Refusal(500, "invalid attachment image limit")
    return limit
  }
  const perDoc = count(limits?.imagesPerDoc, IMAGE_LIMIT_DEFAULTS.perDoc)
  const perTurn = count(limits?.imagesPerTurn, IMAGE_LIMIT_DEFAULTS.perTurn)
  return { imageBytes, videoBytes, perDoc, perTurn }
}

function checkedSha(asset) {
  if (typeof asset.sha256 !== "string" || !SHA256.test(asset.sha256)) {
    throw new Refusal(500, `the decoded attachment ${asset.id ?? ""} has no valid sha256`)
  }
  return asset.sha256
}

function assetIdsInOrder(turns, assets) {
  const ids = []
  const seen = new Set()
  const visit = (blocks) => {
    if (!Array.isArray(blocks)) return
    for (const block of blocks) {
      if (block?.type === "asset" && typeof block.ref === "string") {
        if (!assets.has(block.ref)) throw new Refusal(500, `the decoded conversation names an unknown attachment: ${block.ref}`)
        if (!seen.has(block.ref)) {
          seen.add(block.ref)
          ids.push(block.ref)
        }
      } else if (block?.type === "tool_result") {
        visit(block.content)
      }
    }
  }
  for (const turn of turns ?? []) visit(turn?.blocks)
  for (const id of assets.keys()) {
    if (!seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

const sha256Of = (bytes) => createHash("sha256").update(bytes).digest("hex")

function unreadable(asset, reason) {
  return {
    inline: unreadableNote({
      reason,
      mediaType: asset.mime,
      name: asset.title,
      inToolResult: Array.isArray(asset.path) && asset.path.length > 2,
    }),
  }
}

function numberRanges(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b)
  const ranges = []
  for (const number of sorted) {
    const last = ranges.at(-1)
    if (last && number === last[1] + 1) last[1] = number
    else ranges.push([number, number])
  }
  return ranges.map(([first, last]) => (first === last ? `${first}` : `${first}\u2013${last}`)).join(", ")
}

function imageLimitLabel(converted, maxImages) {
  const skipped = converted.imagesSkipped
  if (Array.isArray(skipped)) {
    const limited = skipped
      .filter((entry) => entry?.reason === "limit" || /image limit/i.test(String(entry?.reason)))
      .map((entry) => entry.index)
      .filter((index) => Number.isInteger(index))
    return limited.length ? numberRanges(limited) : null
  }
  const attached = converted.images?.length ?? 0
  if (maxImages < converted.imagesFound && converted.imagesFound > attached && attached === maxImages) {
    const first = attached + 1
    return first === converted.imagesFound ? `${first}` : `${first}\u2013${converted.imagesFound}`
  }
  return null
}

function officeInline(asset, converted, maxImages) {
  const extra = (converted.notes ?? [])
    .filter((note) => !/image limit/i.test(String(note)))
    .map((note) => {
      const text = String(note)
      return text.startsWith("[") && text.endsWith("]") ? text : `[${text}]`
    })
  if (converted.truncated && !extra.some((note) => /truncat/i.test(note))) {
    extra.push(`[The document was truncated to ${OFFICE_LIMITS.maxChars} characters.]`)
  }
  const label = imageLimitLabel(converted, maxImages)
  if (label) extra.push(`[Images ${label} of this document were not attached (image limit).]`)
  const title = typeof asset.title === "string" ? asset.title.trim() : ""
  const body = title ? `[document: ${title}]\n${converted.text}\n[end of document]` : converted.text
  return extra.length ? body + "\n" + extra.join("\n") : body
}

function planOffice(id, asset, attachments, quota) {
  if (!Buffer.isBuffer(asset.bytes) || !asset.bytes.length) throw new Refusal(500, `the decoded binary document ${id} has no bytes`)
  const maxImages = Math.min(quota.perDoc, Math.max(0, quota.perTurn - quota.direct - quota.used))
  let converted
  try {
    const kind = officeKindOf({ mediaType: asset.mime, title: asset.title, bytes: asset.bytes })
    if (kind === null) return { id, output: unreadable(asset, "binary") }
    if (kind === "legacy" || kind === "encrypted") return { id, output: unreadable(asset, kind) }
    converted = officeToText(asset.bytes, kind, { ...OFFICE_LIMITS, maxImages })
  } catch (error) {
    if (!(error instanceof OfficeError)) throw error
    const reason = ["legacy", "encrypted", "too_large"].includes(error.code) ? error.code : "office_error"
    return { id, output: unreadable(asset, reason) }
  }
  const images = (converted.images ?? []).map((image) => {
    const sha256 = sha256Of(image.bytes)
    return {
      mime: image.mime,
      bytes: image.bytes,
      sha256,
      file: path.join(attachments, `${sha256}.${MEDIA_TYPES[image.mime] ?? "bin"}`),
    }
  })
  quota.used += images.length
  return {
    id,
    output: { inline: officeInline(asset, converted, maxImages), ...(images.length ? { images } : {}) },
    files: images.map((image) => ({ file: image.file, bytes: image.bytes })),
  }
}

function planAsset(id, asset, readable, limits, attachments, quota) {
  if (!asset || typeof asset !== "object") throw new Refusal(500, `the decoded attachment ${id} is missing`)
  const sha256 = checkedSha(asset)
  if (asset.kind === "pdf") {
    if (!readable.has(id)) return { id, output: { identityOnly: true } }
    if (!Buffer.isBuffer(asset.bytes) || !asset.bytes.length) throw new Refusal(500, `the decoded PDF ${id} has no bytes`)
    return {
      id,
      file: path.join(attachments, `${sha256.slice(0, HEX_PREFIX)}.pdf`),
      bytes: asset.bytes,
      output: null,
      readable: true,
    }
  }
  if (asset.kind === "text") {
    if (typeof asset.text !== "string") throw new Refusal(500, `the decoded text document ${id} has no text`)
    const inline = documentText(asset)
    if (inline === null) throw new Refusal(500, `the decoded text document ${id} could not be inlined`)
    return { id, output: { inline } }
  }
  if (asset.kind === "note") {
    if (typeof asset.note !== "string") throw new Refusal(500, `the decoded note ${id} has no text`)
    return { id, output: { inline: asset.note } }
  }
  if (asset.kind === "binary") return planOffice(id, asset, attachments, quota)
  if (asset.kind !== "image" && asset.kind !== "video") {
    throw new Refusal(500, `the decoded attachment ${id} has an unknown kind: ${asset.kind}`)
  }
  const type = (typeof asset.mime === "string" && Object.hasOwn(SAME_TYPE, asset.mime)) ? SAME_TYPE[asset.mime] : asset.mime
  if (typeof type !== "string" || !Object.hasOwn(MEDIA_TYPES, type) || !type.startsWith(asset.kind + "/")) {
    throw shapeRefusal(`agy-tui takes images and videos in supported formats only; ${id} is ${asset.mime || "untyped"}`)
  }
  if (!Buffer.isBuffer(asset.bytes) || !asset.bytes.length) {
    throw new Refusal(500, `the decoded ${asset.kind} ${id} has no bytes`)
  }
  const max = asset.kind === "video" ? limits.videoBytes : limits.imageBytes
  if (asset.bytes.length > max) {
    throw shapeRefusal(`${asset.kind} ${id} is ${Math.ceil(asset.bytes.length / MB)} MB; agy attaches up to ${max / MB} MB of one`)
  }
  return {
    id,
    file: path.join(attachments, `${sha256}.${MEDIA_TYPES[type]}`),
    bytes: asset.bytes,
    output: null,
    readable: false,
  }
}

function ensureAttachments(ws) {
  const dir = path.join(ws, "attachments")
  try {
    fs.mkdirSync(dir, { mode: 0o700 })
  } catch (error) {
    if (error.code !== "EEXIST" || !isDirectory(dir)) {
      throw new Refusal(500, `agy-tui couldn't make the turn's attachment folder: ${error.message}`)
    }
  }
  return dir
}

let writeSequence = 0

function writeOnce(file, bytes, written) {
  if (written.has(file)) return file
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${++writeSequence}.tmp`)
  try {
    fs.writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 })
    fs.renameSync(temp, file)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {}
    throw new Refusal(500, `agy-tui couldn't write an attachment: ${error.message}`)
  }
  written.set(file, file)
  return file
}

// stageAssets writes only what the turn can use: images and videos as sha256
// named paste files, readable PDFs under ws/attachments, and text documents as
// inline strings. The workspace itself belongs to the caller and is never created here.
export function stageAssets(decoded, readableIds, ws, limits) {
  if (!decoded || !(decoded.assets instanceof Map)) throw new Refusal(500, "decoded.assets must be a Map")
  const assets = decoded.assets
  const bounded = checkedLimits(limits)
  const readable = readableSet(readableIds)
  const order = assetIdsInOrder(decoded.turns, assets)
  if (decoded.model && !/^gemini-/i.test(decoded.model) && order.some((id) => assets.get(id)?.kind === "video")) {
    throw shapeRefusal(`${decoded.model} takes no video; a Gemini model does`)
  }
  checkedWorkspace(ws)
  const attachments = path.join(ws, "attachments")
  const direct = order.filter((id) => assets.get(id)?.kind === "image").length
  const quota = { direct, used: 0, perDoc: bounded.perDoc, perTurn: bounded.perTurn }
  const plans = order.map((id) => planAsset(id, assets.get(id), readable, bounded, attachments, quota))
  const needsFiles = plans.some((plan) => plan.file || plan.files?.length)
  if (needsFiles) ensureAttachments(ws)

  const written = new Map()
  const rendered = new Map()
  for (const plan of plans) {
    if (plan.file) {
      writeOnce(plan.file, plan.bytes, written)
      rendered.set(plan.id, plan.readable ? { readable: plan.file } : { paste: plan.file })
    } else if (plan.files) {
      for (const file of plan.files) writeOnce(file.file, file.bytes, written)
      rendered.set(plan.id, plan.output)
    } else {
      rendered.set(plan.id, plan.output)
    }
  }
  return rendered
}
