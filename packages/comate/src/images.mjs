export const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const IMAGES_MAX = 5

function parseDataUrl(url) {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(String(url ?? "").trim())
  if (!match) return undefined
  const mime = match[1].trim().toLowerCase()
  const base64 = match[2].replace(/\s+/g, "")
  if (!IMAGE_MIMES.has(mime) || !base64) return undefined
  const approxBytes = Math.floor((base64.length * 3) / 4)
  if (approxBytes > IMAGE_MAX_BYTES) return undefined
  return { mime, base64 }
}

export function extractImagePart(part) {
  if (!part || typeof part !== "object") return undefined
  if (part.type === "image_url") {
    return parseDataUrl(typeof part.image_url === "string" ? part.image_url : part.image_url?.url)
  }
  if (part.type === "input_image") {
    return parseDataUrl(typeof part.image_url === "string" ? part.image_url : part.image_url?.url)
  }
  if (part.type === "image") {
    const media = String(part.source?.media_type ?? "").trim().toLowerCase()
    if (part.source?.type === "base64" && IMAGE_MIMES.has(media)) {
      const base64 = String(part.source.data ?? "").replace(/\s+/g, "")
      if (base64 && Math.floor((base64.length * 3) / 4) <= IMAGE_MAX_BYTES) {
        return { mime: media, base64 }
      }
    }
    return parseDataUrl(part.image_url)
  }
  return undefined
}

export function collectImages(messages) {
  const lastUser = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m?.role === "user")
  if (!Array.isArray(lastUser?.content)) return []
  const out = []
  for (const part of lastUser.content) {
    const img = extractImagePart(part)
    if (img) {
      out.push({
        ...img,
        name: `image-${out.length + 1}.${img.mime.slice("image/".length)}`,
      })
      if (out.length >= IMAGES_MAX) break
    }
  }
  return out
}

export function maskImages(messages) {
  return (Array.isArray(messages) ? messages : []).map((m) => {
    if (!Array.isArray(m?.content) || !m.content.some((p) => extractImagePart(p))) return m
    return {
      ...m,
      content: m.content.map((p) => (extractImagePart(p) ? { type: "text", text: "[image]" } : p)),
    }
  })
}
