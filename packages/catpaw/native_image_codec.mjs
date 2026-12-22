// Official-style CatPaw image preparation for inline data URLs.
//
// Mirrors the compression ladder found in the vendor CLI:
//   target 1,048,576 B, hard max 3,145,728 B, resize steps
//   [2000,1600,1280,1024,800,640], JPEG qualities [85,75,65,50,35,25].
// The original is passed through when it already fits target and both
// dimensions are <= 2000. Otherwise resize -> JPEG quality ladder. Returns
// undefined when no attempt fits the hard limit.
//
// The plugin runs in Bun for magpie deployments (Bun.Image is built in). Under
// runtimes without that codec the original URL is returned unchanged, which
// keeps the previous behaviour instead of making images unusable.

export const OFFICIAL_IMAGE_TARGET_BYTES = 1_048_576
export const OFFICIAL_IMAGE_HARD_BYTES = 3_145_728
// The vendor's 1 MiB target accompanies an S3-upload flow. The plugin sends
// transformed data URLs inline in a 1,000,000-byte native request, so inline
// output uses a smaller decoded-image target that keeps base64 + the rest of
// the request inside that hard transport budget. Direct codec callers retain
// the official three-megabyte hard limit fallback unless they opt in.
export const INLINE_IMAGE_TARGET_BYTES = 640 * 1024
export const OFFICIAL_IMAGE_DIMENSION_STEPS = [2000, 1600, 1280, 1024, 800, 640]
export const OFFICIAL_IMAGE_QUALITY_STEPS = [85, 75, 65, 50, 35, 25]
const MAX_DIMENSION_WITHOUT_RESIZE = 2000
const CACHE_LIMIT = 48

const cache = new Map()

export function clearNativeImageCompressionCache() {
  cache.clear()
}

export function nativeImageCompressionCacheStats() {
  let keyChars = 0, valueUrlChars = 0
  for (const [key, value] of cache) { keyChars += key.length; valueUrlChars += typeof value?.url === "string" ? value.url.length : 0 }
  return { entries: cache.size, keyChars, valueUrlChars }
}

function encodeBase64(buf) {
  return Buffer.from(buf).toString("base64")
}

/**
 * @returns {Promise<{url:string, compressed:boolean, originalBytes:number, bytes:number, width:number, height:number}>}
 */
export async function compressNativeImageDataUrl(url, {
  targetBytes = OFFICIAL_IMAGE_TARGET_BYTES,
  hardMaxBytes = OFFICIAL_IMAGE_HARD_BYTES,
  dimensionSteps = OFFICIAL_IMAGE_DIMENSION_STEPS,
  qualitySteps = OFFICIAL_IMAGE_QUALITY_STEPS,
} = {}) {
  if (!Number.isInteger(targetBytes) || !Number.isInteger(hardMaxBytes) || targetBytes <= 0 || hardMaxBytes < targetBytes) throw new TypeError("invalid image compression byte limits")
  if (!Array.isArray(dimensionSteps) || !dimensionSteps.length || dimensionSteps.some((n) => !Number.isInteger(n) || n <= 0)) throw new TypeError("invalid image dimension ladder")
  if (!Array.isArray(qualitySteps) || !qualitySteps.length || qualitySteps.some((n) => !Number.isInteger(n) || n < 1 || n > 100)) throw new TypeError("invalid image quality ladder")
  if (typeof Bun === "undefined" || typeof Bun.Image !== "function") {
    return { url, compressed: false, originalBytes: null, bytes: null, width: null, height: null, skipped: "no-image-codec" }
  }
  if (typeof url !== "string" || !/^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(url)) throw new TypeError("image compression accepts inline PNG/JPEG/WebP data URLs only")
  // Never retain a multi-megabyte source data URL as a Map key. Keep only a
  // fixed-size content digest; the cached value for a compressed image is the
  // much smaller replacement URL.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url))
  const key = `${targetBytes}:${hardMaxBytes}:${dimensionSteps.join(",")}:${qualitySteps.join(",")}:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`
  const hit = cache.get(key)
  if (hit) {
    // Refresh recency so this is a real LRU (Map preserves insertion order).
    cache.delete(key)
    cache.set(key, hit)
    return { ...hit }
  }
  const comma = url.indexOf(",")
  const raw = Buffer.from(url.slice(comma + 1), "base64")
  if (!raw.length) throw new TypeError("image data URL has no decodable bytes")
  let meta
  try { meta = await new Bun.Image(raw).metadata() } catch (e) { throw new TypeError(`image could not be decoded: ${String(e?.message ?? e)}`) }
  const width = Number(meta?.width), height = Number(meta?.height)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new TypeError("image has invalid dimensions")
  const originalBytes = raw.length
  if (originalBytes <= targetBytes && width <= MAX_DIMENSION_WITHOUT_RESIZE && height <= MAX_DIMENSION_WITHOUT_RESIZE) {
    const result = { url, compressed: false, originalBytes, bytes: originalBytes, width, height }
    cache.set(key, result)
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
    return { ...result }
  }
  let fallback = null
  for (const maxDimension of dimensionSteps) {
    const factor = Math.min(maxDimension / width, maxDimension / height, 1)
    const dw = Math.max(1, Math.floor(width * factor))
    const dh = Math.max(1, Math.floor(height * factor))
    for (const quality of qualitySteps) {
      let encoded
      try {
        const img = new Bun.Image(raw)
        if (factor < 1) img.resize(dw, dh, { fit: "fill" })
        encoded = Buffer.from(await img.jpeg({ quality }).toBuffer())
      } catch (e) {
        throw new TypeError(`image compression failed: ${String(e?.message ?? e)}`)
      }
      const candidate = {
        url: `data:image/jpeg;base64,${encodeBase64(encoded)}`,
        compressed: true,
        originalBytes,
        bytes: encoded.length,
        width: dw,
        height: dh,
        originalWidth: width,
        originalHeight: height,
        quality,
        maxDimension,
      }
      if (encoded.length <= targetBytes) {
        cache.set(key, candidate)
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
        return { ...candidate }
      }
      if (!fallback && encoded.length <= hardMaxBytes) fallback = candidate
    }
  }
  if (fallback) {
    cache.set(key, fallback)
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
    return { ...fallback }
  }
  throw new TypeError(`image could not be compressed under the ${hardMaxBytes}-byte hard limit`)
}
