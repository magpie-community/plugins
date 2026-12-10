// Open Design's image models on the unified media task API.
//
// Magpie's public images routes arrive here in two shapes. Text-only
// generations pass through unchanged. An edit arrives as multipart from
// Magpie, or as JSON with data URLs from a direct plugin caller. References
// are uploaded through the documented three-step media flow, submitted as
// committed asset IDs, and polled until the async task has image assets.

import { randomUUID } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  catalogRows,
  errorJSON,
  issuesOf,
  json,
  responseJSON,
  sleep,
  sniff,
  workspaceHeaders,
} from "./video.mjs"

const ORIGIN = "https://amr-link.open-design.ai"
const MEDIA = `${ORIGIN}/api/v1/media`
const GENERATIONS = `${ORIGIN}/v1/images/generations`
const MAX_BODY = 64 * 1024 * 1024
const MAX_IMAGE = 50 * 1024 * 1024
const MAX_ASSET = 50 * 1024 * 1024
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"])
const SUBMIT_ATTEMPTS = 3
const RETRY_STATUSES = new Set([502, 503, 504])
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 5
const COMPLETED = new Set(["succeeded", "success", "completed", "done"])
const FAILED = new Set(["failed", "error", "cancelled", "canceled", "expired"])
const RUNNING = new Set(["running", "processing", "in_progress", "generating"])
// How long an edit may take from this adapter's first step (reference
// uploads included) until it gives up polling and answers 504 "submitted
// and may still finish". Seedream edits routinely need 40-50s, so the old
// 50s budget cut them off. Magpie core waits Settings' Image generation
// timeout (imageTimeout, minutes: 5 when 0, at most 60) for a drawing, so
// the budget follows it, less a margin so this adapter's own 504 with the
// task id comes back before core gives up. When settings.json can't be
// read, OPENDESIGN_EDIT_BUDGET_MS (milliseconds) is used, else 270s.
const DEFAULT_BUDGET = 270_000
const BUDGET_MARGIN = 30_000
const BUDGET_LEAST = 10_000
const CORE_IMAGE_TIMEOUT_DEFAULT = 5
const CORE_IMAGE_TIMEOUT_MOST = 60
const BUDGET_ENV = "OPENDESIGN_EDIT_BUDGET_MS"
const POLL_DELAYS = [1000, 2000, 4000]
// no gap between two polls of an edit task is longer than this
const MAX_POLL_GAP = 5_000
const COST = { input: 0, output: 0, cache: { read: 0, write: 0 } }
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const BAD_IMAGE = "reference image must be a JPEG, PNG or WebP data: URL or uploaded file"

// A zero-cost schema probe showed the edit endpoint accepts size and
// quality. A resolved edit profile is sent as the nested output object; the
// legacy tier-only size remains for a model without edit profiles.
export const OPTION_SUPPORT = Object.freeze({
  size: "recognized",
  quality: "recognized",
})

const nanoProfiles = [
  ["1:1", "1K"], ["1:1", "2K"], ["16:9", "1K"], ["16:9", "2K"],
  ["9:16", "1K"], ["9:16", "2K"], ["4:3", "1K"], ["4:3", "2K"],
  ["3:4", "1K"], ["3:4", "2K"],
].map(([aspect_ratio, resolution]) => ({ aspect_ratio, resolution }))
const gptProfiles = [
  ["1:1", "1K"], ["4:3", "1K"], ["3:4", "1K"], ["1:1", "2K"],
  ["16:9", "2K"], ["9:16", "2K"], ["4:3", "2K"], ["3:4", "2K"],
].map(([aspect_ratio, resolution]) => ({ aspect_ratio, resolution }))
const seedream55Profiles = [
  { aspect_ratio: "1:1", resolution: "1K" },
  { aspect_ratio: "1:1", resolution: "2K" },
]
const seedream5Profiles = [
  ["1:1", "2K"], ["16:9", "2K"], ["9:16", "2K"], ["4:3", "2K"], ["3:4", "2K"],
].map(([aspect_ratio, resolution]) => ({ aspect_ratio, resolution }))
const seedream50ProProfiles = [
  ["1:1", "1K"], ["1:1", "2K"], ["16:9", "2K"], ["9:16", "2K"], ["4:3", "2K"], ["3:4", "2K"],
].map(([aspect_ratio, resolution]) => ({ aspect_ratio, resolution }))
const nanoLiteProfiles = [
  ["1:1", "1K"], ["16:9", "1K"], ["9:16", "1K"], ["4:3", "1K"], ["3:4", "1K"],
].map(([aspect_ratio, resolution]) => ({ aspect_ratio, resolution }))

const profileSet = (profiles, fallback, legacyAliases) => ({
  profiles,
  default: fallback,
  ...(legacyAliases && { legacyAliases }),
})

export const IMAGE_MODELS = Object.freeze({
  "seedream-5.5": {
    name: "Seedream 5.5",
    capabilities: {
      edits: true,
      max_input_images: 1,
      sizes: { values: ["1K", "2K"], default: "1K" },
      profiles: { edits: profileSet(seedream55Profiles, { aspect_ratio: "1:1", resolution: "1K" }, { "1K": { aspect_ratio: "1:1", resolution: "1K" }, "2K": { aspect_ratio: "1:1", resolution: "2K" } }) },
    },
  },
  "seedream-5.0": {
    name: "Seedream 5.0",
    capabilities: {
      edits: true,
      max_input_images: 5,
      sizes: { values: ["1K", "2K"], default: "1K" },
      profiles: { edits: profileSet(seedream5Profiles, { aspect_ratio: "1:1", resolution: "2K" }) },
    },
  },
  "seedream-5.0-pro": {
    name: "Seedream 5.0 Pro",
    capabilities: {
      edits: true,
      max_input_images: 5,
      sizes: { values: ["1K", "2K"], default: "1K" },
      profiles: { edits: profileSet(seedream50ProProfiles, { aspect_ratio: "1:1", resolution: "2K" }) },
    },
  },
  "seedream-5.0-flash": {
    name: "Seedream 5.0 Flash",
    capabilities: {
      edits: true,
      max_input_images: 10,
      sizes: { values: ["1K", "1.5K", "2K"], default: "1K" },
    },
  },
  "nano-banana-2": {
    name: "Nano Banana 2",
    capabilities: {
      edits: true,
      max_input_images: 5,
      sizes: { values: ["1K", "2K"], default: "1K" },
      profiles: { edits: profileSet(nanoProfiles, { aspect_ratio: "1:1", resolution: "2K" }) },
    },
  },
  "nano-banana-2-lite": {
    name: "Nano Banana 2 Lite",
    capabilities: {
      edits: true,
      max_input_images: 5,
      sizes: { values: ["1K"], default: "1K" },
      profiles: { edits: profileSet(nanoLiteProfiles, { aspect_ratio: "1:1", resolution: "1K" }) },
    },
  },
  "gpt-image-2": {
    name: "GPT Image 2",
    capabilities: {
      edits: true,
      max_input_images: 5,
      sizes: { values: ["1K", "2K"], default: "1K" },
      quality: { values: ["high", "low", "medium"], default: "low" },
      profiles: { edits: profileSet(gptProfiles, { aspect_ratio: "16:9", resolution: "2K" }, { "1K": { aspect_ratio: "1:1", resolution: "1K" }, "2K": { aspect_ratio: "1:1", resolution: "2K" } }) },
    },
  },
  "gpt-image-2.6-flare": {
    name: "GPT Image 2.6 Flare",
    capabilities: {
      edits: true,
      max_input_images: 16,
      sizes: { values: [], default: null },
      quality: { values: ["high", "low", "medium"], default: "low" },
    },
  },
  "gpt-image-2.6-sunburst": {
    name: "GPT Image 2.6 Sunburst",
    capabilities: {
      edits: true,
      max_input_images: 16,
      sizes: { values: [], default: null },
      quality: { values: ["high", "low", "medium"], default: "low" },
    },
  },
})

// The model list and its caps belong to the account that read them. A
// second signed-in account must not edit with the first account's catalog.
const CATALOGS = new Map()
const text = (value) => typeof value === "string" && value.trim() ? value.trim() : ""
const record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {}
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra })
const abortReason = (signal) => signal.reason ?? new Error("The operation was aborted")
const clone = (value) => JSON.parse(JSON.stringify(value))

export function imagePath(input) {
  let path
  try { path = new URL(String(input), "https://local").pathname } catch { return null }
  const found = /\/v1\/images\/(generations|edits)\/?$/.exec(path)
  return found ? { kind: found[1] } : null
}

function editable(id, caps, hardCap = IMAGE_MODELS[id]?.capabilities.max_input_images) {
  const cap = Number.isInteger(hardCap) && hardCap > 0 ? hardCap : caps?.max_input_images
  const max = Number.isInteger(cap) && cap > 0 ? cap : undefined
  return caps?.edits === true && max ? { max } : undefined
}

function imageServed(id, spec) {
  const caps = spec.capabilities ?? {}
  const edit = editable(id, caps)
  const max = edit?.max
  return {
    id,
    name: text(spec.name) || id,
    api: { id, url: `${ORIGIN}/v1`, npm: "@ai-sdk/openai-compatible" },
    status: "active",
    headers: {},
    options: {},
    cost: COST,
    limit: { context: 0, output: 0 },
    capabilities: {
      temperature: false,
      reasoning: false,
      attachment: true,
      toolcall: false,
      input: { text: true, image: true, audio: false, video: false, pdf: false },
      output: { text: false, image: true, audio: false, video: false, pdf: false },
      interleaved: false,
      ...(max && { max_input_images: max }),
    },
    ...(max && { max_input_images: max }),
    modalities: { input: ["text", "image"], output: ["image"] },
    supported_endpoint_types: ["image-generation", ...(edit ? ["image-edit"] : [])],
    release_date: "",
    variants: {},
  }
}

export function imageConfigModels() {
  return Object.fromEntries(Object.entries(IMAGE_MODELS).map(([id, spec]) => [id, {
    ...imageServed(id, spec),
    attachment: true,
    tool_call: false,
    reasoning: false,
    modalities: { input: ["text", "image"], output: ["image"] },
    variants: {},
  }]))
}

const editCaps = (row) => record(record(row?.capabilities).profiles).edits ?? record(row?.profiles).edits
const editShared = (row) => {
  const profile = record(editCaps(row))
  return {
    profiles: Array.isArray(profile.profiles) ? profile.profiles.filter((p) => text(p?.aspect_ratio) && text(p?.resolution)).map((p) => ({ aspect_ratio: text(p.aspect_ratio), resolution: text(p.resolution) })) : undefined,
    default: profile.default && text(profile.default.aspect_ratio) && text(profile.default.resolution) ? { aspect_ratio: text(profile.default.aspect_ratio), resolution: text(profile.default.resolution) } : undefined,
    legacyAliases: record(profile.legacyAliases),
  }
}

// normalized is the edit capability record: the seed's for a known model,
// with an account row's own facts merged over it. Discovery serializes from
// it and an edit validates against it, so the two cannot drift.
function normalized(row, id) {
  const caps = record(row?.capabilities)
  const known = IMAGE_MODELS[id]?.capabilities
  const shared = editShared(row)
  const max = Number.isInteger(known?.max_input_images) && known.max_input_images > 0
    ? known.max_input_images
    : Number.isInteger(caps.max_input_images) && caps.max_input_images > 0 ? caps.max_input_images : undefined
  const quality = record(caps.quality).values ? clone(caps.quality) : known?.quality ? clone(known.quality) : undefined
  const sizes = caps.sizes ? clone(caps.sizes) : known?.sizes ? clone(known.sizes) : undefined
  const profiles = shared.profiles
    ? { edits: profileSet(shared.profiles, shared.default ?? shared.profiles[0], Object.keys(shared.legacyAliases).length ? shared.legacyAliases : undefined) }
    : known?.profiles
      ? clone(known.profiles)
      : undefined
  return {
    edits: caps.edits === true,
    ...(max && { max_input_images: max }),
    ...(sizes && { sizes }),
    ...(quality && { quality }),
    ...(profiles && { profiles }),
  }
}

// imageServed strips the edit capability record down to the public discovery
// shape; the record itself stays for validation.
function fromRow(row, id) {
  return imageServed(id, {
    name: text(row?.display_name ?? row?.name ?? row?.displayName) || IMAGE_MODELS[id]?.name || id,
    capabilities: normalized(row, id),
  })
}

export function isImageRow(row) {
  const kind = text(row?.kind ?? row?.type ?? row?.output_modality).toLowerCase()
  if (["image", "images", "image_generation", "image_generations", "image_edit", "image_edits"].includes(kind)) return true
  const outputs = row?.output_modalities ?? row?.architecture?.output_modalities ?? row?.modalities?.output ?? row?.capabilities?.output
  if (Array.isArray(outputs)) return outputs.includes("image") && !outputs.includes("text") && !outputs.includes("video")
  return outputs?.image === true && !outputs?.text && !outputs?.video
}

export function imageModels(body) {
  const out = {}
  for (const row of catalogRows(body)) {
    const id = text(row?.id ?? row?.model ?? row?.model_id)
    if (!id || !isImageRow(row)) continue
    if (!editable(id, record(row?.capabilities))) continue
    out[id] = fromRow(row, id)
  }
  return out
}

export function learnImageCatalog(key, body) {
  const rows = imageModels(body)
  const models = new Map()
  const caps = new Map()
  for (const row of catalogRows(body)) {
    const id = text(row?.id ?? row?.model ?? row?.model_id)
    if (!id || !isImageRow(row)) continue
    const capabilities = normalized(row, id)
    caps.set(id, capabilities)
    const model = rows[id]
    if (model) models.set(id, model)
  }
  CATALOGS.set(text(key), { complete: true, models, caps })
  return rows
}

// A refused media list (401/403) is the account's own answer, not a gap: it
// denies every image model until the next successful catalog replaces it. It
// is recorded as a complete, empty catalog so a later transient failure and
// the seed fallback both leave it alone.
export function denyImageCatalog(key) {
  CATALOGS.set(text(key), { complete: true, models: new Map(), caps: new Map() })
}

export function resetImageCatalog(key) {
  if (key === undefined) CATALOGS.clear()
  else CATALOGS.delete(text(key))
}

export function imageCatalogFor(key) {
  return Object.fromEntries(CATALOGS.get(text(key))?.models ?? [])
}

export function hasImageCatalog(key) {
  return !!CATALOGS.get(text(key))?.complete
}

function modelSpec(id, key) {
  const account = CATALOGS.get(text(key))
  if (account?.complete) {
    const capabilities = account.caps.get(id)
    if (!capabilities || !account.models.has(id)) return undefined
    return { capabilities: { ...capabilities, edits: true } }
  }
  return IMAGE_MODELS[id]
}

function maxReferences(id, key) {
  return modelSpec(id, key)?.capabilities?.max_input_images
}

function checkModel(id, n, key) {
  const spec = modelSpec(id, key)
  if (!spec || spec.capabilities?.edits !== true) throw fail(400, `${id} is not an editable image model on Open Design`)
  const max = maxReferences(id, key)
  if (!max) throw fail(400, `${id} has no known reference-image limit; refusing an edit rather than guessing one`)
  if (n !== 1) throw fail(400, "image edits return one image per request; n must be 1")
  return { spec, max }
}

function normalMime(value) {
  let mime = String(value ?? "").split(";")[0].trim().toLowerCase()
  return mime === "image/jpg" ? "image/jpeg" : mime
}

function jpegEnd(bytes) {
  for (let i = bytes.length - 2; i >= 2; i--) if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) return true
  return false
}

function pngEnd(bytes) {
  return bytes.length >= 12 && bytes.toString("latin1", bytes.length - 8, bytes.length - 4) === "IEND"
}

function webpEnd(bytes) {
  const size = bytes.length >= 8 ? bytes.readUInt32LE(4) + 8 : 0
  return bytes.length >= 12 && Math.abs(bytes.length - size) <= 1
}

function validImage(bytes, mime) {
  if (!bytes.length) return false
  const sniffed = sniff(bytes)
  if (!sniffed || sniffed !== mime) return false
  if (mime === "image/png") return pngEnd(bytes)
  if (mime === "image/jpeg") return jpegEnd(bytes)
  if (mime === "image/webp") return webpEnd(bytes)
  return false
}

function imageBytes(bytes, declared, maxImage = MAX_IMAGE) {
  const buf = Buffer.from(bytes)
  let mime = normalMime(declared)
  if (!mime || mime === "application/octet-stream" || mime === "binary/octet-stream") mime = sniff(buf)
  if (!IMAGE_MIMES.has(mime)) throw fail(400, BAD_IMAGE)
  if (!buf.length || buf.length > maxImage) throw fail(400, `reference image must be between 1 byte and ${maxImage} bytes`)
  if (!validImage(buf, mime)) throw fail(400, "reference image is corrupt or its MIME does not match its bytes")
  return { bytes: buf, mime }
}

function dataImage(url, maxImage = MAX_IMAGE) {
  if (!/^data:/i.test(String(url))) throw fail(400, BAD_IMAGE)
  const found = /^data:([^,]*),(.*)$/is.exec(String(url))
  if (!found) throw fail(400, "reference image data: URL is malformed")
  const params = found[1].split(";").map((part) => part.trim().toLowerCase())
  const mime = normalMime(params[0])
  if (!params.includes("base64") || !IMAGE_MIMES.has(mime)) throw fail(400, "reference image must be a base64 JPEG, PNG or WebP data: URL")
  const encoded = found[2]
  if (!encoded || !BASE64.test(encoded)) throw fail(400, "reference image data: URL must use standard padded base64")
  const bytes = Buffer.from(encoded, "base64")
  if (!bytes.length || bytes.toString("base64") !== encoded) throw fail(400, "reference image data: URL is malformed")
  return imageBytes(bytes, mime, maxImage)
}

function referenceSource(value) {
  if (value instanceof Blob) return value
  if (typeof value === "string") return value
  const item = record(value)
  const imageURL = typeof item.image_url === "object" ? item.image_url?.url : item.image_url
  return text(item.data ?? item.url ?? imageURL ?? item.b64_json ?? item.asset_id)
}

function addReference(out, value) {
  if (value === undefined || value === null || value === "") return
  out.push(value)
}

function referencesOf(body) {
  const out = []
  const image = body.image
  if (Array.isArray(image)) for (const value of image) addReference(out, value)
  else if (image !== undefined) addReference(out, image)
  for (const key of ["images", "reference_images"]) {
    const values = body[key]
    if (values === undefined) continue
    const list = Array.isArray(values) ? values : [values]
    for (const value of list) addReference(out, value)
  }
  return out
}

async function readLimitedBytes(stream, limit) {
  const reader = stream.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = Buffer.from(value)
      total += chunk.length
      if (total > limit) throw fail(413, `request body exceeds ${limit} bytes`)
      chunks.push(chunk)
    }
  } finally {
    // a Request's body is a tee branch: awaiting cancel() waits for the
    // unread sibling and hangs an over-cap stream, so cancel is left to settle
    reader.cancel().catch(() => {})
    try { reader.releaseLock() } catch {}
  }
  return Buffer.concat(chunks, total)
}

async function rawBody(body, headers, maxBody) {
  if (body === undefined || body === null) return Buffer.alloc(0)
  if (typeof body === "string") {
    if (Buffer.byteLength(body) > maxBody) throw fail(413, `request body exceeds ${maxBody} bytes`)
    return Buffer.from(body)
  }
  if (Buffer.isBuffer(body)) {
    if (body.length > maxBody) throw fail(413, `request body exceeds ${maxBody} bytes`)
    return body
  }
  if (body instanceof ArrayBuffer) {
    if (body.byteLength > maxBody) throw fail(413, `request body exceeds ${maxBody} bytes`)
    return Buffer.from(body)
  }
  if (ArrayBuffer.isView(body)) {
    if (body.byteLength > maxBody) throw fail(413, `request body exceeds ${maxBody} bytes`)
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  }
  const declared = Number(new Headers(headers ?? undefined).get("content-length"))
  if (Number.isFinite(declared) && declared > maxBody) throw fail(413, `request body exceeds ${maxBody} bytes`)
  if (body instanceof ReadableStream) return readLimitedBytes(body, maxBody)
  if (typeof body.arrayBuffer === "function") {
    const length = Number(body.size ?? body.length)
    if (Number.isFinite(length) && length > maxBody) throw fail(413, `request body exceeds ${maxBody} bytes`)
    const bytes = Buffer.from(await body.arrayBuffer())
    if (bytes.length > maxBody) throw fail(413, `request body exceeds ${maxBody} bytes`)
    return bytes
  }
  throw fail(400, "request body must be JSON or multipart form data")
}

function formEntries(form) {
  const out = {}
  for (const [name, value] of form.entries()) {
    const key = name.endsWith("[]") ? name.slice(0, -2) : name
    if (typeof value !== "string") {
      if (key === "mask" || key === "markup") throw fail(400, "image masks and markup are not supported by this adapter")
      if (key === "image" || key === "images") (out.image ??= []).push(value)
      else (out[key] ??= []).push(value)
      continue
    }
    if (key === "mask" || key === "markup") throw fail(400, "image masks and markup are not supported by this adapter")
    if (name === "image" || name === "image[]" || key === "image") (out.image ??= []).push(value)
    else if (key === "images") (out.images ??= []).push(value)
    else out[key] = value
  }
  return out
}

async function parseInput(body, headers, maxBody) {
  const type = new Headers(headers ?? undefined).get("content-type") ?? ""
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const encoded = new Response(body)
    await rawBody(encoded.body, encoded.headers, maxBody)
    return { shape: "multipart", value: formEntries(body) }
  }
  const raw = await rawBody(body, headers, maxBody)
  if (/^multipart\/form-data/i.test(type)) {
    let form
    try { form = await new Response(raw, { headers: { "content-type": type } }).formData() }
    catch { throw fail(400, "request body must be multipart form data") }
    return { shape: "multipart", value: formEntries(form) }
  }
  let parsed
  try { parsed = JSON.parse(raw.length ? raw.toString("utf8") : "{}") } catch {}
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw fail(400, "request body must be a JSON object")
  return { shape: "json", value: parsed }
}

function field(value) {
  if (Array.isArray(value)) return value.length === 1 ? value[0] : value.at(-1)
  return value
}

async function validateReferences(values, max, maxImage) {
  const out = []
  for (const original of values) {
    let value = original
    if (typeof value !== "string" && !(value instanceof Blob)) value = referenceSource(value)
    if (value instanceof Blob) {
      if (value.size > maxImage) throw fail(400, `reference image must be between 1 byte and ${maxImage} bytes`)
      out.push(imageBytes(Buffer.from(await value.arrayBuffer()), value.type, maxImage))
    } else {
      const source = text(value)
      if (!source) throw fail(400, "reference image is empty")
      if (/^https?:\/\//i.test(source)) throw fail(400, "reference image URLs are not downloaded; send the image as a data: URL or an uploaded file")
      if (!/^data:/i.test(source)) throw fail(400, BAD_IMAGE)
      out.push(dataImage(source, maxImage))
    }
    if (out.length > max) throw fail(400, `this model accepts at most ${max} reference image${max === 1 ? "" : "s"}`)
  }
  return out
}

const gcd = (a, b) => b ? gcd(b, a % b) : a

function ratioOf(value) {
  const ratio = text(value).toLowerCase()
  if (!ratio || ratio === "auto") return ""
  const found = /^(\d{1,5})\s*[:/x×]\s*(\d{1,5})$/.exec(ratio)
  const a = Number(found?.[1])
  const b = Number(found?.[2])
  if (!a || !b) throw fail(400, "ratio must be a positive WIDTH:HEIGHT")
  const divisor = gcd(a, b)
  return `${a / divisor}:${b / divisor}`
}

function sizeShape(value) {
  const size = text(value).toLowerCase()
  if (!size || size === "auto") return {}
  if (/^\d+(?:\.\d+)?k$/.test(size)) return { tier: size === "1.0k" ? "1K" : size === "1.5k" ? "1.5K" : size === "2.0k" ? "2K" : size.toUpperCase() }
  const found = /^(\d{1,5})\s*[x×*]\s*(\d{1,5})$/.exec(size)
  if (found) {
    const width = Number(found[1])
    const height = Number(found[2])
    if (width < 1 || height < 1 || width > 4096 || height > 4096) throw fail(400, "size dimensions must be between 1 and 4096 pixels")
    const divisor = gcd(width, height)
    return { ratio: `${width / divisor}:${height / divisor}`, shape: width / height, longest: Math.max(width, height), pixels: `${width}x${height}` }
  }
  const ratio = ratioOf(size)
  if (ratio) return { ratio }
  throw fail(400, 'size must be WIDTHxHEIGHT, a ratio such as 16:9, or a resolution tier such as 1K')
}

function profilesOf(spec) {
  const edit = spec?.capabilities?.profiles?.edits
  if (!edit || !Array.isArray(edit.profiles) || !edit.profiles.length) throw fail(400, "this image model has no edit size profiles; omit size, ratio and quality or choose a model with a supported edit profile")
  return edit
}

function tierOf(shape) {
  if (shape.longest <= 1024) return "1K"
  if (shape.longest <= 2048) return "2K"
  throw fail(400, "size is above the largest supported 2K edit profile")
}

function sameRatio(a, b) {
  const [aw, ah] = a.split(":").map(Number)
  const [bw, bh] = b.split(":").map(Number)
  if (!aw || !ah || !bw || !bh) return false
  if (Math.sign(aw - ah) !== Math.sign(bw - bh)) return false
  return Math.abs(Math.log((aw / ah) / (bw / bh))) <= Math.log(1.01)
}

function resolveProfile(spec, { tier, ratio, shape, longest, quality, resolution }) {
  const profiles = profilesOf(spec)
  const pairs = profiles.profiles
  let candidate
  const wanted = tier || resolution || ""
  if (longest) {
    const t = tierOf({ longest })
    const same = pairs.filter((p) => p.resolution === t).filter((p) => sameRatio(p.aspect_ratio, shape.ratio))
    if (!same.length) throw fail(400, "size must match a supported edit profile within 1%")
    candidate = same[0]
  } else if (wanted) {
    const r = ratio || profileRatio(profiles, wanted)
    candidate = pairs.find((p) => p.resolution === wanted && p.aspect_ratio === r)
    if (!candidate) throw fail(400, `${r || "the default ratio"} is not available at size ${wanted} on this model; omit size or choose a supported pair`)
  } else if (ratio) {
    const fallback = profiles.default
    const tiers = { "1K": 1, "1.5K": 2, "2K": 3, "4K": 4 }
    candidate = pairs.find((p) => p.aspect_ratio === ratio && p.resolution === fallback?.resolution)
      ?? pairs.filter((p) => p.aspect_ratio === ratio).sort((a, b) => (tiers[a.resolution] ?? 99) - (tiers[b.resolution] ?? 99))[0]
    if (!candidate) throw fail(400, `${ratio} is not a supported edit aspect ratio on this model`)
  } else if (quality) {
    const fallback = profiles.default
    candidate = fallback && pairs.find((p) => p.aspect_ratio === fallback.aspect_ratio && p.resolution === fallback.resolution)
    if (!candidate) throw fail(400, "this model has no default edit profile")
  }
  return { ...(candidate ?? {}), ...(quality && quality !== (spec?.capabilities?.quality?.default ?? "") ? { quality } : {}) }
}

function profileRatio(profiles, tier) {
  const aliases = profiles.legacyAliases ?? {}
  const aliased = aliases[tier]
  if (aliased?.aspect_ratio) return aliased.aspect_ratio
  const pair = profiles.profiles.find((p) => p.resolution === tier && p.aspect_ratio === "1:1")
  return pair?.aspect_ratio ?? ""
}

function optionsOf(body, spec, support = OPTION_SUPPORT) {
  const shape = sizeShape(field(body.size))
  const direct = []
  for (const key of ["ratio", "aspect_ratio"]) {
    const value = text(field(body[key]))
    if (value) direct.push({ key, value: ratioOf(value) })
  }
  if (direct.length > 1 && new Set(direct.map((x) => x.value)).size > 1) throw fail(400, "ratio and aspect_ratio disagree")
  const directRatio = direct[0]?.value ?? ""
  if (shape.ratio && directRatio && shape.ratio !== directRatio) throw fail(400, "size and ratio disagree")
  const rawResolution = text(field(body.resolution))
  let directResolution = ""
  if (rawResolution && rawResolution.toLowerCase() !== "auto") {
    const found = sizeShape(rawResolution)
    if (!found.tier) throw fail(400, "resolution must be 1K or 2K")
    directResolution = found.tier
  }
  if (shape.tier && directResolution && shape.tier !== directResolution) throw fail(400, "size and resolution disagree")
  const sizeKind = shape.tier ? "tier" : shape.pixels ? "pixel" : shape.ratio ? "ratio" : ""
  if ((sizeKind && directRatio) || (sizeKind && directResolution) || (directRatio && directResolution)) {
    throw fail(400, "send one geometry choice: a size, or a standalone ratio or resolution; combining them is refused rather than dropping one")
  }
  const ratio = shape.ratio || directRatio || ""
  const tier = shape.tier || ""
  const resolution = directResolution || ""
  const rawQuality = text(field(body.quality))
  const quality = rawQuality && rawQuality.toLowerCase() !== "auto" ? rawQuality.toLowerCase() : ""
  if (quality) {
    const allowed = spec?.capabilities?.quality?.values
    if (Array.isArray(allowed) && allowed.length) {
      if (!allowed.includes(quality)) throw fail(400, `quality must be one of ${allowed.join(", ")}`)
    } else if (!["standard", "auto"].includes(quality)) {
      throw fail(400, "this image model does not accept a named quality")
    }
  }
  if (!tier && !resolution && !ratio && !shape.pixels && !quality) return {}
  const out = {}
  const profile = spec?.capabilities?.profiles?.edits
  const geometry = tier || resolution || ratio || shape.pixels
  if (profile && geometry) {
    const resolved = resolveProfile(spec, { tier, resolution, ratio, shape, longest: shape.longest, quality })
    if (!resolved?.aspect_ratio || !resolved?.resolution) throw fail(400, "this image model has no matching edit size profile")
    out.output = { aspect_ratio: resolved.aspect_ratio, resolution: resolved.resolution }
  } else if (!profile && (tier || resolution)) {
    const named = tier || resolution
    const values = spec?.capabilities?.sizes?.values
    if (!Array.isArray(values) || !values.includes(named)) throw fail(400, `${named} is not a supported edit size on this model`)
    out.size = named
  } else if (!profile && geometry) {
    throw fail(400, "this image model has no edit size profiles; omit size, ratio and quality or choose a model with a supported edit profile")
  }
  if (quality && quality !== (spec?.capabilities?.quality?.default ?? "")) {
    if (quality === "standard" && !spec?.capabilities?.quality) return out
    if (support.quality === "not_recognized") throw fail(400, "Open Design does not accept quality for this edit; omit it")
    out.quality = quality
  }
  return out
}

// Authorized calls use redirect "manual" and follow at most MAX_REDIRECTS
// hops, keeping the key only when the next URL is still https://amr-link.open-design.ai.
// A cross-origin https hop is followed without the key; anything that is not https is refused.
function transport({ key, fetch, signal, workspace }) {
  return async (verb, target, { body, contentType, label, idempotencyKey, accept = "application/json", redirect = "follow", auth = true } = {}) => {
    let url = /^https:\/\//i.test(target) ? target : MEDIA + target
    const headers = { accept }
    let data = body
    if (body !== undefined && !(body instanceof Uint8Array)) {
      headers["content-type"] = "application/json"
      data = JSON.stringify(body)
    } else if (contentType) headers["content-type"] = contentType
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey

    const once = async (nextUrl) => {
      const hopHeaders = { ...headers }
      if (auth && new URL(nextUrl).origin === ORIGIN) {
        hopHeaders.authorization = `Bearer ${key}`
        // the workspace an account was signed in to bills the task
        Object.assign(hopHeaders, workspaceHeaders(workspace))
      }
      try {
        return await fetch(nextUrl, { method: verb, headers: hopHeaders, body: data, signal, redirect: "manual" })
      } catch (error) {
        if (signal?.aborted) throw error
        throw fail(502, `Open Design ${label}: ${error?.message ?? error}`, { network: true })
      }
    }

    if (redirect === "manual") return await once(url)

    for (let hop = 0; ; hop++) {
      const res = await once(url)
      const location = REDIRECT_STATUSES.has(res.status) ? res.headers.get("location") : null
      if (!location) return res
      await discard(res)
      if (hop >= MAX_REDIRECTS) throw fail(502, `Open Design ${label}: redirected too many times`)
      let next
      try { next = new URL(location, url) } catch { throw fail(502, `Open Design ${label}: redirected to an invalid URL`) }
      if (next.protocol !== "https:") throw fail(502, `Open Design ${label}: redirected away from HTTPS`)
      url = next.href
    }
  }
}

function sanitizeSaid(value, key) {
  const plain = typeof value === "string" ? value : value?.message
  if (typeof plain !== "string") return ""
  const secret = text(key)
  const scrubbed = plain
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[link]")
    .replace(/(?:sk-amr-|vela_ctrl_)[A-Za-z0-9._-]+/g, "[secret]")
  return (secret ? scrubbed.split(secret).join("[secret]") : scrubbed)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300)
}

async function upstreamError(res, label, key) {
  const raw = await res.text().catch(() => "")
  let body = null
  try { body = raw ? JSON.parse(raw) : null } catch {}
  const secret = text(key)
  const plain = [body?.error?.message, body?.message, body?.error, body?.error?.code, body?.code, raw]
    .find((value) => typeof value === "string" && value.trim()) ?? ""
  const scrubbed = secret && plain.includes(secret) ? plain.split(secret).join("[secret]") : plain
  const said = sanitizeSaid(scrubbed)
  const issues = issuesOf(body).map((value) => sanitizeSaid(value, key)).filter(Boolean)
  const words = [said, issues.length ? `(${issues.join("; ")})` : ""].filter(Boolean).join(" ")
  const status = res.status >= 400 && res.status < 500 ? res.status : 502
  return fail(status, `Open Design ${label}: HTTP ${res.status}${words ? `: ${words}` : ""}`, res.status === 401 ? { signIn: "expired" } : {})
}

async function discard(res) {
  try { await res.body?.cancel() } catch {}
}

export async function uploadBytes(bytes, mime, send, key) {
  const created = await send("POST", "/uploads", { body: { mime_type: mime, size_bytes: bytes.length }, label: "reference image upload" })
  if (!created.ok) throw await upstreamError(created, "reference image upload", key)
  const body = await responseJSON(created)
  const id = text(body?.asset_id ?? body?.assetId ?? body?.id ?? body?.data?.asset_id)
  const target = text(body?.upload_url ?? body?.uploadUrl ?? body?.data?.upload_url)
  if (!id || !/^https:\/\//i.test(target)) throw fail(502, "Open Design upload returned no HTTPS upload_url and asset_id")
  const put = await send("PUT", target, { body: bytes, contentType: mime, label: "reference image bytes upload", accept: "*/*", auth: false })
  if (!put.ok) throw fail(502, `Open Design reference image bytes upload: HTTP ${put.status}`)
  const committed = await send("POST", `/uploads/${encodeURIComponent(id)}/commit`, { body: {}, label: "reference image commit" })
  if (!committed.ok) throw await upstreamError(committed, "reference image commit", key)
  return id
}

function taskId(body) {
  return text(body?.task_id ?? body?.taskId ?? body?.id ?? body?.data?.task_id ?? body?.data?.id)
}

function statusOf(body) {
  const upstream = text(body?.status ?? body?.task_status ?? body?.state).toLowerCase()
  if (COMPLETED.has(upstream)) return "completed"
  if (FAILED.has(upstream)) return "failed"
  if (RUNNING.has(upstream)) return "running"
  return "queued"
}

function failureOf(body, key) {
  const error = body?.error
  const plain = typeof error === "string" ? text(error) : ""
  return sanitizeSaid(error?.message ?? body?.message ?? body?.error_message ?? plain, key) || "Open Design image edit failed"
}

function assetURLs(body) {
  const assets = Array.isArray(body?.assets) ? body.assets : Array.isArray(body?.data?.assets) ? body.data.assets : []
  const urls = []
  for (const asset of assets) {
    const url = text(asset?.url ?? asset?.download_url ?? asset?.downloadUrl)
    if (url && /^https:\/\//i.test(url)) urls.push(url)
  }
  return urls
}

function timestamp(body) {
  const value = Number(body?.created_at ?? body?.createdAt ?? body?.created)
  return Number.isFinite(value) && value > 0 ? Math.floor(value > 1e12 ? value / 1000 : value) : Math.floor(Date.now() / 1000)
}

async function downloadAsset(url, fetch, signal, maxAsset) {
  if (!/^https:\/\//i.test(url)) throw fail(502, "Open Design image asset URL is not HTTPS")
  let res
  try {
    res = await fetch(url, { method: "GET", headers: { accept: "image/*" }, signal, redirect: "follow" })
  } catch (error) {
    if (signal?.aborted) throw error
    throw fail(502, "Open Design image asset download failed")
  }
  if (!res.ok) throw fail(502, `Open Design image asset download: HTTP ${res.status}`)
  const length = Number(res.headers.get("content-length"))
  if (Number.isFinite(length) && length > maxAsset) throw fail(502, "Open Design image asset exceeds the download limit")
  if (!res.body) throw fail(502, "Open Design image asset download was empty")
  const chunks = []
  let total = 0
  for await (const chunk of res.body) {
    const bytes = Buffer.from(chunk)
    total += bytes.length
    if (total > maxAsset) throw fail(502, "Open Design image asset exceeds the download limit")
    chunks.push(bytes)
  }
  if (!total) throw fail(502, "Open Design image asset download was empty")
  return { bytes: Buffer.concat(chunks), contentType: normalMime(res.headers.get("content-type")) }
}

function settingsFile() {
  const xdg = process.env.XDG_CONFIG_HOME
  if (xdg && xdg.startsWith("/")) return join(xdg, "magpie", "settings.json")
  return join(homedir(), ".config", "magpie", "settings.json")
}

// coreImageWaitMs is magpie's Image generation timeout in milliseconds,
// read from settings.json as core's Settings.ImageWait reads it, or null
// when the file can't be read or isn't JSON.
let settingsMemo = { file: "", stamp: "", minutes: null }
function coreImageWaitMs(file = settingsFile()) {
  let stamp
  try {
    const st = statSync(file)
    stamp = `${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
  if (settingsMemo.file !== file || settingsMemo.stamp !== stamp) {
    let minutes = null
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"))
      const m = Number(parsed?.imageTimeout)
      minutes = Number.isFinite(m) && m >= 1 ? Math.min(Math.floor(m), CORE_IMAGE_TIMEOUT_MOST) : CORE_IMAGE_TIMEOUT_DEFAULT
    } catch {
      minutes = null
    }
    settingsMemo = { file, stamp, minutes }
  }
  return settingsMemo.minutes === null ? null : settingsMemo.minutes * 60_000
}

export function editBudgetMs({ env = process.env, coreWaitMs = coreImageWaitMs } = {}) {
  const core = coreWaitMs()
  if (core !== null && core !== undefined) return Math.max(BUDGET_LEAST, core - BUDGET_MARGIN)
  const fromEnv = Number(String(env?.[BUDGET_ENV] ?? "").trim())
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv
  return DEFAULT_BUDGET
}

async function createEdit(input, send, { credential, fetch, signal, idempotencyKey, retryDelay, budget, now, sleep: nap, maxImage, maxAsset, pollDelays }) {
  const body = input.value
  const model = text(field(body.model))
  const prompt = text(field(body.prompt))
  if (!model) throw fail(400, "model is required")
  if (!prompt) throw fail(400, "prompt is required")
  for (const name of ["mask", "markup"]) {
    const value = body[name]
    if (value === undefined || value === null || value === "") continue
    if (Array.isArray(value) && value.length === 0) continue
    throw fail(400, "image masks and markup are not supported by this adapter")
  }
  const rawN = body.n
  const n = rawN === undefined || rawN === "" ? 1 : rawN === 1 || rawN === "1" ? 1 : fail(400, "n must be 1")
  const { spec, max } = checkModel(model, n, credential)
  const refs = referencesOf({ image: body.image, images: body.images, reference_images: body.reference_images })
  if (!refs.length) throw fail(400, "an image edit needs at least one reference image")
  if (refs.length > max) throw fail(400, `${model} accepts at most ${max} reference image${max === 1 ? "" : "s"}`)
  const references = await validateReferences(refs, max, maxImage)
  const support = OPTION_SUPPORT
  const options = optionsOf(body, { ...spec, id: model }, support)
  const responseFormat = text(field(body.response_format))
  if (responseFormat && responseFormat !== "url" && responseFormat !== "b64_json") throw fail(400, 'response_format must be "url" or "b64_json"')
  if (responseFormat === "b64_json" && support.b64_json === "not_recognized") throw fail(400, "Open Design does not support b64_json on this edit")
  const outputFormat = text(field(body.output_format))
  if (outputFormat && outputFormat.toLowerCase() !== "png") throw fail(400, 'Open Design image edits return PNG; output_format must be "png"')

  const assets = []
  for (const reference of references) assets.push(await uploadBytes(reference.bytes, reference.mime, send, credential))
  if (signal?.aborted) throw abortReason(signal)
  // Nothing is charged until the edit is submitted: if the reference uploads
  // used up the budget, refuse here instead of submitting a paid edit that the
  // first poll would then answer with 504.
  if (now() >= budget) throw fail(504, "OpenDesign edit budget ran out while uploading references; nothing was submitted or charged.")
  const payload = { model, prompt, images: assets, ...options }
  const key = idempotencyKey || randomUUID()
  let task
  for (let attempt = 1; ; attempt++) {
    let submitted
    try {
      submitted = await send("POST", "/images/edits", { body: payload, label: "image edit submission", idempotencyKey: key })
    } catch (error) {
      if (!error?.network || attempt >= SUBMIT_ATTEMPTS || now() >= budget) throw error
      await nap(retryDelay * attempt, signal)
      continue
    }
    if (RETRY_STATUSES.has(submitted.status) && attempt < SUBMIT_ATTEMPTS && now() < budget) {
      await discard(submitted)
      await nap(retryDelay * attempt, signal)
      continue
    }
    if (!submitted.ok) {
      const error = await upstreamError(submitted, "image edit submission", credential)
      if (RETRY_STATUSES.has(submitted.status)) error.status = submitted.status
      throw error
    }
    task = taskId(await responseJSON(submitted))
    break
  }
  if (!task) throw fail(502, "Open Design image edit submission returned no task_id")

  let index = 0
  for (;;) {
    if (signal?.aborted) throw abortReason(signal)
    if (now() >= budget) throw fail(504, `OpenDesign edit was submitted and may still finish. Task ID ${task}. Retrying may create another edit.`, { task })
    let queried
    try {
      queried = await send("GET", `/images/tasks/${encodeURIComponent(task)}`, { label: "image edit task query" })
    } catch (error) {
      if (signal?.aborted) throw error
      throw fail(502, `OpenDesign edit was submitted and may still finish. Task ID ${task}. Polling failed: ${error?.message ?? error}. Retrying may create another edit.`, { task })
    }
    if (!queried.ok) {
      const error = await upstreamError(queried, "image edit task query", credential)
      throw fail(502, `OpenDesign edit was submitted and may still finish. Task ID ${task}. ${error.message}`, { task })
    }
    const body = record(await responseJSON(queried))
    const state = statusOf(body)
    if (state === "failed") throw fail(502, `OpenDesign edit was submitted and may still finish. Task ID ${task}. ${failureOf(body, credential)}`, { task })
    if (state === "completed") {
      const urls = assetURLs(body)
      if (!urls.length) throw fail(502, "Open Design image edit completed with no image asset")
      if (responseFormat === "b64_json") {
        const data = []
        for (const url of urls) {
          const got = await downloadAsset(url, fetch, signal, maxAsset)
          data.push({ b64_json: got.bytes.toString("base64") })
        }
        return json({ created: timestamp(body), data })
      }
      return json({ created: timestamp(body), data: urls.map((url) => ({ url })) })
    }
    const wait = Math.min(MAX_POLL_GAP, pollDelays[Math.min(index, pollDelays.length - 1)])
    index++
    if (now() + wait >= budget) throw fail(504, `OpenDesign edit was submitted and may still finish. Task ID ${task}. Retrying may create another edit.`, { task })
    await nap(wait, signal)
  }
}

async function createGenerations(input, fetch, { key, signal }) {
  const body = input.value
  const model = text(field(body.model))
  const prompt = text(field(body.prompt))
  if (!model) throw fail(400, "model is required")
  if (!prompt) throw fail(400, "prompt is required")
  const guarded = ["image", "images", "image_url", "input_image", "input_reference", "reference_images", "mask", "markup"]
  for (const name of guarded) {
    const value = body[name]
    if (value === undefined || value === null || value === "") continue
    if (Array.isArray(value) && value.length === 0) continue
    throw fail(400, "image inputs are not accepted by /v1/images/generations; send reference images to /v1/images/edits", { field: name })
  }
  if (input.shape === "multipart") throw fail(400, "image inputs are not accepted by /v1/images/generations; send reference images to /v1/images/edits")
  return { upstream: GENERATIONS, body }
}

export async function handleImageFetch(url, { method = "GET", body, headers, signal } = {}, {
  key,
  fetch = globalThis.fetch,
  idempotencyKey,
  retryDelay = 1000,
  budgetMs,
  now = () => Date.now(),
  sleep: nap = sleep,
  pollDelays = POLL_DELAYS,
  limits = {},
  workspace,
} = {}) {
  const route = imagePath(url)
  if (!route) return null
  if (signal?.aborted) throw abortReason(signal)
  const verb = String(method).toUpperCase()
  try {
    if (verb !== "POST") return errorJSON(405, `use POST to ${route.kind === "edits" ? "edit an image" : "generate an image"}`)
    const input = await parseInput(body, headers, limits.maxBodyBytes ?? MAX_BODY)
    const send = transport({ key, fetch, signal, workspace })
    if (route.kind === "generations") {
      const out = await createGenerations(input, fetch, { key, signal })
      const res = await send("POST", out.upstream, { body: out.body, label: "text-to-image" })
      if (!res.ok) throw await upstreamError(res, "text-to-image", key)
      return res
    }
    return await createEdit(input, send, {
      credential: key,
      fetch,
      signal,
      idempotencyKey,
      retryDelay,
      budget: now() + (budgetMs ?? editBudgetMs()),
      now,
      sleep: nap,
      maxAsset: limits.maxAssetBytes ?? MAX_ASSET,
      maxImage: limits.maxImageBytes ?? MAX_IMAGE,
      pollDelays,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    return errorJSON(Number.isInteger(error?.status) ? error.status : 502, sanitizeSaid(error?.message ?? String(error), key) || "Open Design image request failed", error?.signIn)
  }
}

export const _imageInternal = {
  transport,
  assetURLs,
  dataImage,
  failureOf,
  imageBytes,
  maxReferences,
  optionsOf,
  profilesOf,
  ratioOf,
  referencesOf,
  resolveProfile,
  sizeShape,
  statusOf,
  tar: taskId,
  upstreamError,
  validateReferences,
}
