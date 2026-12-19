import { randomUUID } from "node:crypto"
let dnsLookup
let netModule
let tlsConnect
try {
  const [dns, netImport, tls] = await Promise.all([import("node:dns/promises"), import("node:net"), import("node:tls")])
  dnsLookup = dns.lookup
  netModule = netImport
  tlsConnect = tls.connect
} catch {}


const ORIGIN = "https://amr-link.open-design.ai"
const MEDIA = `${ORIGIN}/api/v1/media`
const CHAT = `${ORIGIN}/v1`
const MAX_UPLOAD = 50 * 1024 * 1024
const MAX_VIDEO_ITEM = 8_000_000
const MAX_VIDEO_TOTAL = 16_000_000
const REFERENCE_VIDEO_MODEL = "doubao-seedance-2-6-261215"
const isIP = (value) => netModule?.isIP?.(value) ?? 0
const MAX_IMAGES = 5
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"])
const ROLES = new Set(["first_frame", "last_frame", "reference"])
const COST = { input: 0, output: 0, cache: { read: 0, write: 0 } }
const SUBMIT_ATTEMPTS = 3
const RETRY_STATUSES = new Set([502, 503, 504])
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 5
const NOT_AN_IMAGE = "reference image must be a data: URL, an uploaded file or an asset_id"

export const VIDEO_MODELS = Object.freeze({
  [REFERENCE_VIDEO_MODEL]: { name: "Seedance 2.6", min: 4, max: 30, resolutions: ["720p", "1080p", "4K"], ratios: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"], images: 1, referenceVideos: true },
  "doubao-seedance-2-5-260628": { name: "Seedance 2.5", min: 4, max: 30, seconds: 5, resolutions: ["480p", "720p", "1080p"], ratios: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"], images: 1 },
  "doubao-seedance-2-5-flash-261115": { name: "Seedance 2.5 Flash", min: 4, max: 30, seconds: 5, resolutions: ["480p", "720p"], ratios: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"], images: 1 },
  "doubao-seedance-2-0-260128": { name: "Seedance 2.0", min: 4, max: 30, seconds: 5, resolutions: ["480p", "720p", "1080p", "4k"], ratios: ["16:9", "9:16", "1:1"], images: 1 },
  "wan-2.7": { name: "Wan 2.7", min: 2, max: 15, seconds: 5, resolutions: ["720p", "1080p"], ratios: ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4"], images: 1 },
  "magi-2": { name: "MAGI-2", min: 4, max: 5, seconds: 5, resolutions: ["1080p"], ratios: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"], images: 5 },
})

const text = (value) => typeof value === "string" && value.trim() ? value.trim() : ""
const record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {}
const given = (value) => value !== undefined && value !== null && value !== ""
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra })
const abortReason = (signal) => signal.reason ?? new Error("The operation was aborted")

// workspaceHeaders names the workspace a request is billed to, as Open
// Design's own clients do: x-vela-workspace-id, the one header the console
// and the vela CLI's own API and media client send for a workspace. The
// vela CLI sends X-Open-Design-Workspace-Id only on an Open Design app run,
// always beside that run's X-Open-Design-Run-Id, and amr-link refuses it
// without one (409 open_design_run_id_required, plugins#2259); a magpie
// request is no such run, so it is never sent. An account signed in with no
// workspace chosen sends nothing, and its requests go to the account's own
// default, as they always did.
export function workspaceHeaders(workspace) {
  const id = text(workspace?.id ?? workspace)
  return id ? { "x-vela-workspace-id": id } : {}
}

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })
}

export function errorJSON(status, message, signIn) {
  const type = status === 401 ? "authentication_error"
    : status === 403 ? "permission_error"
      : status === 429 ? "rate_limit_error"
        : status < 500 ? "invalid_request_error" : "upstream_error"
  return json({ error: { message, type } }, status, signIn ? { "X-Magpie-Sign-In": signIn } : {})
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal))
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortReason(signal))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export function videoPath(input) {
  let path
  try { path = new URL(String(input), "https://local").pathname } catch { return null }
  if (/\/v1\/videos\/?$/.test(path)) return { kind: "create" }
  const found = /\/v1\/videos\/([^/]+)(?:\/(content))?\/?$/.exec(path)
  if (!found) return null
  let id
  try { id = decodeURIComponent(found[1]) } catch { id = found[1] }
  return { kind: found[2] === "content" ? "content" : "get", id }
}

export function videoConfigModels() {
  return Object.fromEntries(Object.entries(VIDEO_MODELS).map(([id, spec]) => [id, {
    id,
    name: spec.name,
    attachment: true,
    tool_call: false,
    reasoning: false,
    limit: { context: 0, output: 0 },
    cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    modalities: { input: spec.referenceVideos ? ["text", "image", "video"] : ["text", "image"], output: ["video"] },
    variants: {},
  }]))
}

function videoServed(id, name) {
  return {
    id,
    name: text(name) || VIDEO_MODELS[id]?.name || id,
    api: { id, url: CHAT, npm: "@ai-sdk/openai-compatible" },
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
      input: { text: true, image: true, audio: false, video: id === REFERENCE_VIDEO_MODEL, pdf: false },
      output: { text: false, image: false, audio: false, video: true, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: {},
  }
}

export function catalogRows(body) {
  if (Array.isArray(body)) return body
  for (const key of ["data", "models"]) if (Array.isArray(body?.[key])) return body[key]
  return []
}

function isVideo(row) {
  const kind = text(row?.kind ?? row?.type ?? row?.output_modality).toLowerCase()
  if (["video", "videos", "video_generation", "video_generations"].includes(kind)) return true
  const outputs = row?.output_modalities ?? row?.architecture?.output_modalities ?? row?.modalities?.output ?? row?.capabilities?.output
  return Array.isArray(outputs) ? outputs.includes("video") && !outputs.includes("text") : outputs?.video === true && outputs?.text !== true
}

export function videoModels(body) {
  const out = {}
  for (const row of catalogRows(body)) {
    const id = text(row?.id ?? row?.model ?? row?.model_id)
    if (id && isVideo(row)) out[id] = videoServed(id, row.name ?? row.display_name ?? row.displayName)
  }
  return out
}

export function withFallbackVideos(models) {
  return { ...Object.fromEntries(Object.keys(VIDEO_MODELS).map((id) => [id, videoServed(id)])), ...models }
}

// ---- request fields ------------------------------------------------------------

const gcd = (a, b) => b ? gcd(b, a % b) : a

function sizeOf(size) {
  const value = text(size).toLowerCase()
  if (!value) return {}
  if (value === "auto" || value === "adaptive") return { ratio: "adaptive" }
  if (/^(?:\d{3,4}p|4k)$/.test(value)) return { resolution: value }
  const found = /^(\d{1,5})\s*[x×*:]\s*(\d{1,5})$/.exec(value)
  const width = Number(found?.[1])
  const height = Number(found?.[2])
  if (!width || !height) throw fail(400, "size must be WIDTHxHEIGHT, a ratio such as 16:9, or a resolution such as 720p")
  const divisor = gcd(width, height)
  return { ratio: `${width / divisor}:${height / divisor}`, shape: width / height }
}

function nearestRatio({ ratio, shape }, options) {
  if (ratio === "adaptive") return options.includes("adaptive") ? "adaptive" : ""
  if (options.includes(ratio)) return ratio
  const distance = (option) => {
    const [width, height] = option.split(":").map(Number)
    return Math.abs(Math.log(width / height) - Math.log(shape))
  }
  return options.filter((option) => option !== "adaptive").sort((a, b) => distance(a) - distance(b))[0] ?? ""
}

function ratioOf(value) {
  const ratio = text(value)
  return ratio.toLowerCase() === "auto" ? "adaptive" : ratio
}

function choice(value, options, label) {
  const selected = text(value)
  if (!selected || !options) return selected
  const found = options.find((option) => option.toLowerCase() === selected.toLowerCase())
  if (!found) throw fail(400, `${label} must be one of ${options.join(", ")}`)
  return found
}

function duration(body, model, spec) {
  const raw = body.seconds ?? body.duration
  if (!given(raw)) return spec?.seconds
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) throw fail(400, "video duration must be a whole number of seconds")
  if (spec && (value < spec.min || value > spec.max)) throw fail(400, `${model} duration must be ${spec.min}–${spec.max} seconds`)
  return value
}

function flag(value, label) {
  if (value === true || value === false) return value
  const word = String(value).trim().toLowerCase()
  if (word === "true") return true
  if (word === "false") return false
  throw fail(400, `${label} must be true or false`)
}

// ---- reference images ------------------------------------------------------------

export function sniff(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png"
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp"
  return ""
}

function imageBytes(bytes, declared) {
  let mime = String(declared ?? "").split(";")[0].trim().toLowerCase()
  if (mime === "image/jpg") mime = "image/jpeg"
  if (!mime || mime === "application/octet-stream" || mime === "binary/octet-stream") mime = sniff(bytes)
  if (!IMAGE_MIMES.has(mime)) throw fail(400, "reference image must be JPEG, PNG or WebP")
  if (!bytes.length || bytes.length > MAX_UPLOAD) throw fail(400, "reference image must be between 1 byte and 50 MiB")
  return { bytes, mime }
}

function dataImage(url) {
  const found = /^data:([^,]*),(.*)$/is.exec(url)
  if (!found) throw fail(400, "reference image data: URL is malformed")
  let bytes
  try {
    bytes = /;base64(?:;|$)/i.test(found[1]) ? Buffer.from(found[2], "base64") : Buffer.from(decodeURIComponent(found[2]))
  } catch { throw fail(400, "reference image data: URL is malformed") }
  return imageBytes(bytes, found[1])
}


function videoBytes(bytes, declared) {
  const value = Buffer.from(bytes ?? [])
  if (!value.length) throw fail(400, "reference video must contain at least 1 byte")
  if (value.length > MAX_VIDEO_ITEM) throw fail(400, `reference video must be no larger than ${MAX_VIDEO_ITEM} bytes`)
  const mime = String(declared ?? "").split(";")[0].trim() || "application/octet-stream"
  return { bytes: value, mime }
}

function dataVideo(url) {
  const found = /^data:([^,]*),(.*)$/is.exec(url)
  if (!found) throw fail(400, "reference video data: URL is malformed")
  let bytes
  try {
    if (/;base64(?:;|$)/i.test(found[1])) {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(found[2]) || found[2].replace(/=/g, "").length % 4 === 1) throw new Error("invalid base64")
      bytes = Buffer.from(found[2], "base64")
    } else bytes = Buffer.from(decodeURIComponent(found[2]))
  } catch { throw fail(400, "reference video data: URL is malformed") }
  return videoBytes(bytes, found[1])
}

function videoReferenceOf(value) {
  if (Buffer.isBuffer(value?.bytes) || value?.bytes instanceof Uint8Array) return { bytes: Buffer.from(value.bytes), mime: value.mime }
  if (typeof value === "string") return { source: value.trim() }
  const item = record(value)
  const nested = item.video_url ?? item.videoUrl ?? item.media ?? item.input
  const source = item.asset_id ?? item.assetId ?? item.url ?? (typeof nested === "string" ? nested : nested?.url) ?? item.data ?? item.base64
  if (typeof source === "string") return { source: source.trim(), mime: item.mime ?? item.mime_type ?? nested?.mime }
  throw fail(400, "reference video must be a data: URL, an HTTPS URL, an uploaded file or an asset_id")
}

function videoSources(body) {
  if (body.videos === undefined) return []
  if (!Array.isArray(body.videos) || !body.videos.length || body.videos.length > 10) throw fail(400, "videos must contain between 1 and 10 items")
  return body.videos.map(videoReferenceOf)
}

function ipv6Parts(address) {
  const value = address.toLowerCase().split("%")[0]
  if (!value || value.split("::").length > 2) return null
  const halves = value.split("::")
  const left = halves[0] ? halves[0].split(":") : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : []
  if (left.some((part) => !/^[0-9a-f]{1,4}$/.test(part)) || right.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null
  if (halves.length === 1 && left.length !== 8) return null
  if (halves.length === 2 && left.length + right.length >= 8) return null
  return [...left.map((part) => Number.parseInt(part, 16)), ...Array(8 - left.length - right.length).fill(0), ...right.map((part) => Number.parseInt(part, 16))]
}

function addressAllowed(address) {
  const family = isIP(address)
  if (family === 4) {
    const p = address.split(".").map(Number)
    return !(p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224 || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && (p[1] === 0 || p[1] === 168)) || (p[0] === 198 && (p[1] >= 18 && p[1] <= 19 || p[1] === 51 && p[2] === 100)) || (p[0] === 203 && p[1] === 0 && p[2] === 113))
  }
  if (family !== 6) return false
  const parts = ipv6Parts(address)
  if (!parts) return false
  const first = parts[0]
  const allZero = parts.every((part) => part === 0)
  const loopback = allZero || (parts.slice(0, 7).every((part) => part === 0) && parts[7] === 1)
  if (loopback || first >= 0xfc00 && first <= 0xfdff || first >= 0xfe80 && first <= 0xfebf || first >= 0xff00) return false
  if (first === 0x2001 && parts[1] === 0x0db8) return false
  if (first === 0x2001 && parts[1] === 0x0000) return false
  if (first === 0x2001 && parts[1] === 0x0002 && parts[2] === 0) return false
  if (first === 0x2001 && parts[1] >= 0x0010 && parts[1] <= 0x001f) return false
  if (first === 0x2001 && parts[1] >= 0x0020 && parts[1] <= 0x002f) return false
  if (first === 0x2002) {
    const embedded = `${parts[1] >> 8}.${parts[1] & 255}.${parts[2] >> 8}.${parts[2] & 255}`
    if (!addressAllowed(embedded)) return false
  }
  if (first === 0 && parts[1] === 0xffff) {
    const embedded = `${parts[6] >> 8}.${parts[6] & 255}.${parts[7] >> 8}.${parts[7] & 255}`
    if (!addressAllowed(embedded)) return false
  }
  return true
}

async function fetchPinnedVideo(url, { lookup = dnsLookup, timeout = 15_000 } = {}) {
  let parsed
  try { parsed = new URL(url) } catch { throw fail(400, "reference video URL is malformed") }
  if (parsed.protocol !== "https:") throw fail(400, "reference video URLs must use HTTPS")
  if (typeof lookup !== "function" || typeof tlsConnect !== "function" || typeof netModule?.isIP !== "function") throw fail(400, "reference video URLs are unavailable in this runtime")
  let resolved
  try { resolved = await lookup(parsed.hostname, { all: true }) } catch (error) { throw fail(400, `reference video URL DNS lookup failed: ${error.message}`) }
  const addresses = (Array.isArray(resolved) ? resolved : [resolved]).map((entry) => typeof entry === "string" ? { address: entry, family: isIP(entry) } : entry).filter((entry) => entry?.address)
  if (!addresses.length || addresses.some((entry) => !addressAllowed(entry.address))) throw fail(400, "reference video URL cannot be pinned to a public address")
  const checked = addresses[0]
  const port = parsed.port ? Number(parsed.port) : 443
  return await new Promise((resolve, reject) => {
    let settled = false
    const failOnce = (error) => { if (!settled) { settled = true; reject(error) } }
    const socket = tlsConnect({ host: checked.address, port, servername: parsed.hostname, rejectUnauthorized: true })
    socket.setTimeout(timeout, () => { socket.destroy(); failOnce(fail(400, "reference video URL timed out")) })
    socket.once("secureConnect", () => {
      const host = parsed.host
      socket.write(`GET ${parsed.pathname}${parsed.search} HTTP/1.1\r\nHost: ${host}\r\nAccept: video/*, */*;q=0.8\r\nConnection: close\r\n\r\n`)
    })
    const chunks = []
    let total = 0
    socket.on("data", (chunk) => {
      total += chunk.length
      if (total > MAX_VIDEO_ITEM + 64 * 1024) { socket.destroy(); failOnce(fail(400, `reference video must be no larger than ${MAX_VIDEO_ITEM} bytes`)); return }
      chunks.push(chunk)
    })
    socket.once("error", failOnce)
    socket.once("close", () => {
      if (settled) return
      const raw = Buffer.concat(chunks)
      const split = raw.indexOf(Buffer.from("\r\n\r\n"))
      if (split < 0) return failOnce(fail(400, "reference video URL returned an invalid response"))
      const head = raw.subarray(0, split).toString("latin1")
      const lines = head.split("\r\n")
      const status = Number(lines[0]?.split(" ")[1])
      const headers = {}
      for (const line of lines.slice(1)) { const at = line.indexOf(":"); if (at > 0) headers[line.slice(0, at).toLowerCase()] = line.slice(at + 1).trim() }
      if (!Number.isInteger(status) || status < 200 || status >= 300) return failOnce(fail(400, `reference video URL returned HTTP ${status || "invalid"}`))
      let body = raw.subarray(split + 4)
      if (/chunked/i.test(headers["transfer-encoding"] ?? "")) {
        const parts = []
        let at = 0
        while (at < body.length) {
          const end = body.indexOf(Buffer.from("\r\n"), at)
          if (end < 0) return failOnce(fail(400, "reference video URL returned an invalid response"))
          const length = Number.parseInt(body.subarray(at, end).toString("ascii"), 16)
          if (!Number.isFinite(length)) return failOnce(fail(400, "reference video URL returned an invalid response"))
          at = end + 2
          if (!length) break
          parts.push(body.subarray(at, at + length)); at += length + 2
        }
        body = Buffer.concat(parts)
      }
      if (body.length > MAX_VIDEO_ITEM) return failOnce(fail(400, `reference video must be no larger than ${MAX_VIDEO_ITEM} bytes`))
      settled = true
      resolve(videoBytes(body, headers["content-type"]))
    })
  })
}

async function resolveVideo(source) {
  if (source.bytes) return videoBytes(source.bytes, source.mime)
  if (/^data:/i.test(source.source)) return dataVideo(source.source)
  if (/^https:\/\//i.test(source.source)) return fetchPinnedVideo(source.source)
  if (/^[a-z][a-z0-9+.-]*:/i.test(source.source) || /[\\/\s]/.test(source.source) || !source.source || /^\.+$/.test(source.source)) throw fail(400, "reference video must be a data: URL, an HTTPS URL, an uploaded file or an asset_id")
  return { asset: source.source }
}

function referenceOf(value, role) {
  if (Buffer.isBuffer(value?.bytes)) return { bytes: value.bytes, mime: value.mime, role }
  if (typeof value === "string") return { source: value.trim(), role }
  const item = record(value)
  const url = typeof item.image_url === "string" ? item.image_url : item.image_url?.url
  return { source: text(item.asset_id ?? item.assetId ?? item.url ?? url), role: text(item.role) || role }
}

function allReferences(body) {
  const out = []
  const first = body.input_reference ?? body.input_image
  if (given(first)) out.push(referenceOf(first, "first_frame"))
  const refs = body.reference_images ?? body.images
  if (given(refs) && !Array.isArray(refs)) throw fail(400, "reference_images must be an array")
  for (const value of Array.isArray(refs) ? refs : []) out.push(referenceOf(value, "reference"))
  for (const key of ["last_frame", "last_frame_image"]) if (given(body[key])) out.push(referenceOf(body[key], "last_frame"))
  return out
}

// Open Design's task API takes the roles first_frame, last_frame and
// reference. Its docs give Seedance and Wan one first frame only ("首尾帧
// 暂未开放"), so those keep the first_frame-only check below; MAGI-2 and a
// model only the account's catalog names take a last frame, and Open
// Design's own answer decides the rest.
function checkRole(ref) {
  if (!ROLES.has(ref.role)) throw fail(400, "reference image role must be first_frame, last_frame or reference")
}

function checkCounts(model, spec, refs) {
  if (refs.filter((ref) => ref.role === "first_frame").length > 1) throw fail(400, "a video takes at most one first_frame image")
  if (refs.filter((ref) => ref.role === "last_frame").length > 1) throw fail(400, "a video takes at most one last_frame image")
  if (spec?.images === 1 && refs.some((ref) => ref.role === "last_frame")) throw fail(400, `${model} takes no last_frame image on Open Design, only a first_frame image (input_reference); MAGI-2 takes both`)
  const max = spec?.images ?? MAX_IMAGES
  if (refs.length > max) throw fail(400, `${model} accepts at most ${max} reference image${max === 1 ? "" : "s"}`)
  if (spec?.images === 1 && refs.some((ref) => ref.role !== "first_frame")) throw fail(400, `${model} accepts only a first_frame image (input_reference)`)
}

// checkSource never fetches an image URL: a request could name an address on
// this computer's own network, and its answer would be uploaded to Open Design.
function checkSource(ref) {
  if (ref.bytes) return { role: ref.role, ...imageBytes(ref.bytes, ref.mime) }
  const source = ref.source
  if (/^https?:\/\//i.test(source)) throw fail(400, "reference image URLs are not downloaded; send the image as a data: URL or an uploaded file")
  if (/^data:/i.test(source)) return { role: ref.role, ...dataImage(source) }
  if (!source || /^[a-z][a-z0-9+.-]*:/i.test(source) || /[\\/\s]/.test(source) || /^\.+$/.test(source)) throw fail(400, NOT_AN_IMAGE)
  return { role: ref.role, asset: source }
}

async function assetOf(ref, send) {
  if (ref.asset) return ref.asset
  return uploadBytes(ref.bytes, ref.mime, send)
}

async function videoAssetOf(video, send) {
  if (video.asset) return video.asset
  return uploadBytes(video.bytes, video.mime, send, "reference video")
}

async function uploadBytes(bytes, mime, send, kind = "reference image") {
  const created = await send("POST", "/uploads", { body: { mime_type: mime, size_bytes: bytes.length }, label: `${kind} upload` })
  if (!created.ok) throw await upstreamError(created, `${kind} upload`)
  const body = await responseJSON(created)
  const id = text(body?.asset_id ?? body?.assetId ?? body?.id ?? body?.data?.asset_id)
  const target = text(body?.upload_url ?? body?.uploadUrl ?? body?.data?.upload_url)
  if (!id || !/^https:\/\//i.test(target)) throw fail(502, "Open Design upload returned no HTTPS upload_url and asset_id")
  const put = await send("PUT", target, { body: bytes, contentType: mime, label: `${kind} bytes upload`, accept: "*/*" })
  if (!put.ok) throw fail(502, `Open Design ${kind} bytes upload: HTTP ${put.status}`)
  const committed = await send("POST", `/uploads/${encodeURIComponent(id)}/commit`, { body: {}, label: `${kind} commit` })
  if (!committed.ok) throw await upstreamError(committed, `${kind} commit`)
  return id
}

// ---- request bodies ----------------------------------------------------------------

async function formInput(form) {
  const out = {}
  for (const [name, value] of form.entries()) {
    const field = name.replace(/\[\]$/, "")
    const item = typeof value === "string" ? value : { bytes: Buffer.from(await value.arrayBuffer()), mime: value.type }
    if (field === "reference_images" || field === "images" || field === "videos") (out[field] ??= []).push(item)
    else out[field] ??= item
  }
  return out
}

async function videoInput(body, headers) {
  if (typeof FormData !== "undefined" && body instanceof FormData) return formInput(body)
  const type = new Headers(headers ?? undefined).get("content-type") ?? ""
  if (/^multipart\/form-data/i.test(type)) {
    let form
    try { form = await new Response(body, { headers: { "content-type": type } }).formData() }
    catch { throw fail(400, "request body must be multipart form data") }
    return formInput(form)
  }
  const raw = given(body) && typeof body !== "string" ? await new Response(body).text() : body
  let parsed = null
  try { parsed = JSON.parse(given(raw) ? raw : "{}") } catch {}
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw fail(400, "request body must be a JSON object")
  return parsed
}

// ---- upstream ------------------------------------------------------------------------

// transport sends the account's key to amr-link alone: a presigned upload URL
// and a redirected download never see it. Authorized calls use redirect
// "manual" and follow at most MAX_REDIRECTS hops, keeping the key only when
// the next URL is still https://amr-link.open-design.ai. A cross-origin
// https hop is followed without the key; anything that is not https is refused.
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

export async function responseJSON(res) {
  try { return await res.json() } catch { return null }
}

async function discard(res) {
  try { await res.body?.cancel() } catch {}
}

// issuesOf is what Open Design's validation names, field by field:
// {"error":"invalid_request","issues":[{"path":"model","message":"unknown or unavailable model"}]}
export function issuesOf(body) {
  const list = Array.isArray(body?.issues) ? body.issues : Array.isArray(body?.error?.issues) ? body.error.issues : []
  return list.map((issue) => {
    const path = Array.isArray(issue?.path) ? issue.path.join(".") : text(issue?.path)
    const message = text(issue?.message)
    return message && path ? `${path}: ${message}` : message
  }).filter(Boolean)
}

async function upstreamError(res, label) {
  const raw = await res.text().catch(() => "")
  let body = null
  try { body = raw ? JSON.parse(raw) : null } catch {}
  const said = body
    ? [body.error?.message, body.message, body.error, body.error?.code, body.code].find((value) => typeof value === "string" && value.trim())
    : raw
  const plain = typeof said === "string" && !said.trim().startsWith("<") ? said.trim() : ""
  const issues = issuesOf(body)
  const words = [plain, issues.length ? `(${issues.join("; ")})` : ""].filter(Boolean).join(" ").slice(0, 300)
  const status = res.status >= 400 && res.status < 500 ? res.status : 502
  return fail(status, `Open Design ${label}: HTTP ${res.status}${words ? `: ${words}` : ""}`, res.status === 401 ? { signIn: "expired" } : {})
}

// A submission that fails on the network or at a gateway is sent again with
// the same key and body, so Open Design starts at most one paid task for it.
async function submitTask(payload, send, idempotencyKey, { retryDelay, signal }) {
  for (let attempt = 1; ; attempt++) {
    let res
    try {
      res = await send("POST", "/videos/tasks", { body: payload, label: "video task submission", idempotencyKey })
    } catch (error) {
      if (!error?.network || attempt >= SUBMIT_ATTEMPTS) throw error
      await sleep(retryDelay * attempt, signal)
      continue
    }
    if (!RETRY_STATUSES.has(res.status) || attempt >= SUBMIT_ATTEMPTS) return res
    await discard(res)
    await sleep(retryDelay * attempt, signal)
  }
}

// The content route answers with the MP4 or a redirect to storage; each hop
// is followed here so the key stays on amr-link.
async function downloadVideo(path, send) {
  let target = MEDIA + path
  for (let hop = 0; ; hop++) {
    const res = await send("GET", target, { label: "video content download", accept: "video/mp4, */*", redirect: "manual" })
    const location = REDIRECT_STATUSES.has(res.status) ? res.headers.get("location") : null
    if (!location) return { res, target }
    await discard(res)
    if (hop >= MAX_REDIRECTS) throw fail(502, "Open Design video content download redirected too many times")
    const next = new URL(location, target)
    if (next.protocol !== "https:") throw fail(502, "Open Design video content download redirected away from HTTPS")
    target = next.href
  }
}

// ---- tasks -----------------------------------------------------------------------------

function taskId(body) {
  return text(body?.task_id ?? body?.taskId ?? body?.id ?? body?.data?.task_id ?? body?.data?.id)
}

function statusOf(body) {
  const upstream = text(body.status ?? body.task_status ?? body.state).toLowerCase()
  const progress = Math.max(0, Math.min(100, Number(body.progress) || 0))
  if (["succeeded", "success", "completed", "done"].includes(upstream)) return { status: "completed", progress: 100, upstream }
  if (["failed", "error", "cancelled", "canceled", "expired"].includes(upstream)) return { status: "failed", progress, upstream }
  if (["running", "processing", "in_progress", "generating"].includes(upstream)) return { status: "in_progress", progress, upstream }
  return { status: "queued", progress, upstream }
}

function failure(body, current) {
  const error = body.error
  const plain = typeof error === "string" ? text(error) : ""
  return {
    code: text(error?.code ?? body.error_code ?? body.code) || plain || current.upstream || "failed",
    message: text(error?.message ?? body.message ?? body.error_message ?? body.failure_reason) || plain || `Open Design video generation ${current.upstream || "failed"}`,
  }
}

function timestamp(value) {
  const number = Number(value)
  if (given(value) && Number.isFinite(number) && number > 0) return Math.floor(number > 1e12 ? number / 1000 : number)
  const parsed = Date.parse(String(value ?? ""))
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : Math.floor(Date.now() / 1000)
}

function encodeId(model, task) {
  return `${model}::${task}`
}

function decodeId(id) {
  const value = String(id)
  const at = value.indexOf("::")
  const model = at > 0 ? value.slice(0, at) : ""
  const task = at > 0 ? value.slice(at + 2) : ""
  if (!model || !task || /^\.+$/.test(task)) throw fail(404, "not an Open Design video id")
  return { model, task }
}

// planVideo checks everything a request says before anything is uploaded or
// paid for, and gives the task body without its images.
function planVideo(body) {
  const model = text(body.model)
  if (!model) throw fail(400, "model is required")
  const prompt = text(body.prompt)
  if (!prompt) throw fail(400, "prompt is required")
  const hasReferenceVideos = model === REFERENCE_VIDEO_MODEL && body.videos !== undefined
  const sources = hasReferenceVideos ? videoSources(body) : []
  const videos = sources.map((source) => /^data:/i.test(source.source ?? "") ? dataVideo(source.source) : source.bytes ? videoBytes(source.bytes, source.mime) : source)
  const totalBytes = videos.reduce((total, video) => total + (video.bytes?.length ?? 0), 0)
  if (totalBytes > MAX_VIDEO_TOTAL) throw fail(400, `reference videos must total no more than ${MAX_VIDEO_TOTAL} bytes`)
  const spec = model === REFERENCE_VIDEO_MODEL ? (hasReferenceVideos ? VIDEO_MODELS[model] : undefined) : VIDEO_MODELS[model]
  const payload = { model, prompt }
  if (videos.length === 1 && !/@Video 1(?![0-9])/.test(prompt)) payload.prompt = `${prompt} @Video 1`
  if (videos.length > 1 && !/@Video (?:[1-9]|10)(?![0-9])/.test(prompt)) throw fail(400, "prompt must reference the input videos with @Video N")
  if (hasReferenceVideos && given(body.omni_reference_task_type)) {
    const taskType = text(body.omni_reference_task_type).toLowerCase()
    if (!["auto", "reference", "edit", "extend"].includes(taskType)) throw fail(400, "omni_reference_task_type must be auto, reference, edit or extend")
    payload.omni_reference_task_type = taskType
  } else if (hasReferenceVideos) payload.omni_reference_task_type = "reference"
  const seconds = duration(body, model, spec)
  if (seconds !== undefined) payload.duration = seconds
  const sized = sizeOf(body.size)
  const ratio = text(body.ratio)
    ? choice(ratioOf(body.ratio), spec?.ratios, "video ratio")
    : sized.ratio && spec ? nearestRatio(sized, spec.ratios) : sized.ratio
  if (ratio) payload.ratio = ratio
  const resolution = choice(text(body.resolution) || sized.resolution, spec?.resolutions, "video resolution")
  if (resolution) payload.resolution = resolution
  if (given(body.generate_audio)) {
    const audio = flag(body.generate_audio, "generate_audio")
    if (model === "magi-2" && !audio) throw fail(400, "MAGI-2 always generates native synchronized audio; generate_audio:false is not supported")
    if (model !== "magi-2") payload.generate_audio = audio
  }
  const refs = allReferences(body)
  for (const ref of refs) checkRole(ref)
  checkCounts(model, hasReferenceVideos ? undefined : spec, refs)
  return { model, payload, references: refs.map(checkSource), videos }
}

async function createVideo(body, send, idempotencyKey, options) {
  const { model, payload, references, videos } = planVideo(body)
  if (videos.length) {
    const resolved = []
    let total = 0
    for (const source of videos) {
      const video = await resolveVideo(source)
      if (video.bytes) total += video.bytes.length
      if (total > MAX_VIDEO_TOTAL) throw fail(400, `reference videos must total no more than ${MAX_VIDEO_TOTAL} bytes`)
      resolved.push(video)
    }
    payload.videos = []
    for (const video of resolved) payload.videos.push({ asset_id: await videoAssetOf(video, send) })
  }
  if (references.length) {
    payload.images = []
    for (const ref of references) payload.images.push({ asset_id: await assetOf(ref, send), role: ref.role })
  }
  const res = await submitTask(payload, send, idempotencyKey, options)
  if (!res.ok) throw await upstreamError(res, "video task submission")
  const task = taskId(await responseJSON(res))
  if (!task) throw fail(502, "Open Design video task submission returned no task_id")
  return json({
    id: encodeId(model, task),
    object: "video",
    created_at: Math.floor(Date.now() / 1000),
    status: "queued",
    progress: 0,
    model,
    ...(payload.duration !== undefined ? { seconds: String(payload.duration) } : {}),
  })
}

async function readVideo(id, send, content) {
  const { model, task } = decodeId(id)
  const path = `/videos/tasks/${encodeURIComponent(task)}`
  const res = await send("GET", path, { label: "video task query" })
  if (!res.ok) throw await upstreamError(res, "video task query")
  let body = record(await responseJSON(res))
  if (!given(body.status) && record(body.data).status) body = record(body.data)
  const current = statusOf(body)
  if (!content) {
    const out = { id, object: "video", created_at: timestamp(body.created_at ?? body.createdAt), status: current.status, progress: current.progress, model: text(body.model) || model }
    const seconds = body.duration ?? body.seconds
    if (given(seconds)) out.seconds = String(seconds)
    if (current.status === "failed") out.error = failure(body, current)
    return json(out)
  }
  if (current.status === "failed") throw fail(502, failure(body, current).message)
  if (current.status !== "completed") throw fail(409, `Open Design video is ${current.status}; its content is not ready yet`)
  const { res: download, target } = await downloadVideo(`${path}/content`, send)
  if (!download.ok) {
    if (new URL(target).origin === ORIGIN) throw await upstreamError(download, "video content download")
    throw fail(502, `Open Design video content download: HTTP ${download.status}`)
  }
  const headers = new Headers({ "content-type": download.headers.get("content-type") || "video/mp4" })
  const length = download.headers.get("content-length")
  if (length && !download.headers.has("content-encoding")) headers.set("content-length", length)
  const disposition = download.headers.get("content-disposition")
  if (disposition) headers.set("content-disposition", disposition)
  return new Response(download.body, { status: 200, headers })
}

// handleVideoFetch answers magpie's OpenAI-shaped videos API (POST /videos,
// GET /videos/{id}, GET /videos/{id}/content) from Open Design's media task
// API, or returns null for any other request.
export async function handleVideoFetch(url, { method = "GET", body, headers, signal } = {}, { key, fetch = globalThis.fetch, idempotencyKey = randomUUID(), retryDelay = 1000, workspace } = {}) {
  const route = videoPath(url)
  if (!route) return null
  if (signal?.aborted) throw abortReason(signal)
  const send = transport({ key, fetch, signal, workspace })
  const verb = String(method).toUpperCase()
  try {
    if (route.kind === "create") {
      if (verb !== "POST") return errorJSON(405, "use POST to start a video")
      return await createVideo(await videoInput(body, headers), send, idempotencyKey, { retryDelay, signal })
    }
    if (verb !== "GET") return errorJSON(405, "use GET to read a video")
    return await readVideo(route.id, send, route.kind === "content")
  } catch (error) {
    if (signal?.aborted) throw error
    return errorJSON(Number.isInteger(error?.status) ? error.status : 502, String(error?.message ?? error), error?.signIn)
  }
}

export const _videoInternal = { addressAllowed, allReferences, dataImage, dataVideo, decodeId, duration, encodeId, fetchPinnedVideo, nearestRatio, planVideo, sizeOf, statusOf, videoBytes, transport }
