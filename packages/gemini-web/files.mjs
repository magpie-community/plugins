import { createHash } from "node:crypto"
import { safeFileName, taskFile } from "./enterprise-http.mjs"

const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "text/csv": "csv", "application/json": "json" }

// A data URL holds the file itself. Any other URL is only a link, and stays one.
function dataFile(url, name, mime) {
  const m = /^data:([^;,]*)((?:;[^;,]*)*),([\s\S]*)$/i.exec(String(url ?? ""))
  if (!m) return null
  let bytes
  try { bytes = /;base64$/i.test(m[2]) ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]), "utf8") } catch { return null }
  if (!bytes.length) return null
  const type = String(mime || m[1])
  return { name: String(name ?? "").split(/[\\/]/).pop().replace(/[\r\n[\]]+/g, " ").trim().slice(0, 200), mime: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type.toLowerCase() : "application/octet-stream", bytes }
}

function fileOf(part) {
  if (part?.type === "image_url") return dataFile(part.image_url?.url ?? part.image_url, part.name)
  if (part?.type === "input_image") return dataFile(part.image_url?.url ?? part.image_url ?? part.url, part.name)
  if (part?.type === "file" || part?.type === "input_file") {
    const f = part.file ?? part
    return dataFile(f.file_data, f.filename ?? part.name, f.mime_type)
  }
  return null
}

// attachments gathers the files a request carries, each once, under a name of its own: an agent
// sends the whole conversation every turn, and two pastes are often both called image.png.
// fileText(part) is what stands in the prompt where the file was.
export function attachments() {
  const files = [], ids = new Map()
  const fileText = (part) => {
    const f = fileOf(part)
    if (!f) return ""
    const id = createHash("sha256").update(f.bytes).digest("hex")
    const dot = /^(.*)\.(\w{1,8})$/.exec(f.name)
    const ext = dot?.[2] ?? MIME_EXT[f.mime] ?? "bin", stem = safeFileName(dot?.[1] ?? f.name, "").slice(0, 60)
    let name = stem ? `${stem}.${ext}` : `file-${id.slice(0, 8)}.${ext}`
    if (ids.has(name) && ids.get(name) !== id) name = `${stem || "file"}-${id.slice(0, 16)}.${ext}`
    if (!ids.has(name)) { ids.set(name, id); files.push({ name, mime: f.mime, bytes: f.bytes }) }
    return (f.name && f.name !== name ? f.name + " " : "") + taskFile(name)
  }
  return { files, fileText }
}
