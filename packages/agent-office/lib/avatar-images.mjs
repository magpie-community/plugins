// The image half of the avatar mapping: a validated local PNG path or inline
// data URL becomes a content-addressed file under the page's own avatars/
// folder, and the map the page receives carries that file's name. The page
// loads it like any other page file (as icons/ are loaded), once, with the
// browser's cache: live.js stays small even with every slot filled.
//
// Safety, unchanged from when images travelled as data URLs: imgPath is read
// only from options-declared roots (empty or absent disables it entirely;
// realpath containment blocks symlink escapes), bytes are size-capped and
// magic-checked, and a failed read leaves the ordinary colour/shape entry.
import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"

const AVATAR_IMG_MIN_BYTES = 24
const AVATAR_IMG_MAX_BYTES = 120 * 1024
const AVATAR_IMG_MAX_INLINE_CHARS = 160 * 1024
export const AVATAR_IMG_MAX_ENTRIES = 16
const AVATAR_IMG_CACHE_MAX = 32
// orphaned avatar files are removed only after this much idle time, so a
// briefly removed entry or a concurrent writer never loses a fresh file
const AVATAR_ORPHAN_MIN_AGE_MS = 3600e3

// magic bytes decide both validity and the file extension: a lying MIME
// cannot smuggle a non-image through as an avatar file
function sniffImage(bytes) {
  if (bytes.length < 12) return null
  const hex = bytes.subarray(0, 12).toString("hex")
  if (hex.startsWith("89504e470d0a1a0a")) return "png"
  if (hex.startsWith("ffd8ff")) return "jpg"
  if (hex.startsWith("474946383761") || hex.startsWith("474946383961")) return "gif"
  if (hex.startsWith("52494646") && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "webp"
  return null
}

function resolveContainedPath(roots, imgPath) {
  if (!Array.isArray(roots) || roots.length === 0 || typeof imgPath !== "string" || !isAbsolute(imgPath)) return null
  for (const rootRaw of roots) {
    if (typeof rootRaw !== "string" || !isAbsolute(rootRaw)) continue
    let root
    let target
    try {
      root = realpathSync(rootRaw)
      target = realpathSync(imgPath)
    } catch { continue }
    const rel = relative(root, target)
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) continue
    return target
  }
  return null
}

// a PNG from a whitelisted path: size-capped, read, re-stat'd against a
// rewrite mid-read, magic-checked
function readPngBytes(file) {
  let info
  try { info = statSync(file) } catch { return null }
  if (!info.isFile() || info.size < AVATAR_IMG_MIN_BYTES || info.size > AVATAR_IMG_MAX_BYTES) return null
  let bytes
  try { bytes = readFileSync(file) } catch { return null }
  if (bytes.length < AVATAR_IMG_MIN_BYTES || bytes.length > AVATAR_IMG_MAX_BYTES) return null
  let after
  try { after = statSync(file) } catch { after = null }
  if (after && (after.size !== bytes.length || after.mtimeMs !== info.mtimeMs)) return null // rewritten mid-read; retry next run
  if (sniffImage(bytes) !== "png") return null
  return { bytes, info: after ?? info }
}

function inlineImageBytes(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > AVATAR_IMG_MAX_INLINE_CHARS) return null
  if (!/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value)) return null
  let bytes
  try { bytes = Buffer.from(value.slice(value.indexOf(",") + 1), "base64") } catch { return null }
  if (bytes.length < AVATAR_IMG_MIN_BYTES || bytes.length > AVATAR_IMG_MAX_BYTES) return null
  const ext = sniffImage(bytes)
  return ext ? { bytes, ext } : null
}

// write once under <avatarDir>/avatars/<sha256>.<ext>: content-addressed, so
// an unchanged image is never rewritten (the file already holds those bytes)
function writeAvatarFile(avatarDir, bytes, ext) {
  if (!avatarDir || typeof avatarDir !== "string") return null
  const name = createHash("sha256").update(bytes).digest("hex") + "." + ext
  const dir = join(avatarDir, "avatars")
  const file = join(dir, name)
  try {
    const st = statSync(file)
    if (st.isFile() && st.size === bytes.length) return "avatars/" + name
  } catch {}
  try {
    mkdirSync(dir, { recursive: true })
    const tmp = file + ".tmp"
    writeFileSync(tmp, bytes)
    renameSync(tmp, file)
  } catch { return null }
  return "avatars/" + name
}

// with the map's images materialised, files nobody names any more are swept
// away (old enough that nothing fresh can be caught); nothing is scanned or
// written at all while no entry carries an image
function pruneOrphans(dir, used) {
  let names
  try { names = readdirSync(dir) } catch { return }
  const now = Date.now()
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.(?:png|jpg|webp|gif)$/.test(name) && !name.endsWith(".tmp")) continue
    if (used.has(name)) continue
    let st
    try { st = statSync(join(dir, name)) } catch { continue }
    if (!st.isFile() || now - st.mtimeMs < AVATAR_ORPHAN_MIN_AGE_MS) continue
    try { unlinkSync(join(dir, name)) } catch {}
  }
}

const pathCache = new Map() // realpath -> { mtimeMs, size, img }
const inlineCache = new Map() // data URL -> img

function trimCache(cache) {
  while (cache.size > AVATAR_IMG_CACHE_MAX) cache.delete(cache.keys().next().value)
}

function avatarImage(base, roots, avatarDir) {
  if (typeof base.img === "string" && base.img) {
    const cached = inlineCache.get(base.img)
    if (cached) return cached
    const inl = inlineImageBytes(base.img)
    if (inl) {
      const img = writeAvatarFile(avatarDir, inl.bytes, inl.ext)
      if (img) {
        inlineCache.set(base.img, img)
        trimCache(inlineCache)
        return img
      }
    }
  }
  if (typeof base.imgPath === "string" && base.imgPath) {
    const file = resolveContainedPath(roots, base.imgPath)
    if (!file) return null
    let info
    try { info = statSync(file) } catch { return null }
    const cached = pathCache.get(file)
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.img
    const read = readPngBytes(file)
    if (!read) return null
    const img = writeAvatarFile(avatarDir, read.bytes, "png")
    if (!img) return null
    pathCache.set(file, { mtimeMs: read.info.mtimeMs, size: read.info.size, img })
    trimCache(pathCache)
    return img
  }
  return null
}

// the map the page sees: img names under avatars/ at most MAX_ENTRIES of
// them; imgPath never travels to the page, and an entry without a usable
// image keeps only its colour/shape fields. No file is touched while no
// entry carries an image, so an install with the feature off does nothing.
export function materializeAvatarImages(map, roots, avatarDir) {
  const out = {}
  let images = 0
  let used = null
  for (const [title, entry] of Object.entries(map)) {
    const base = entry && typeof entry === "object" ? entry : {}
    const { img: _inline, imgPath: _path, ...rest } = base
    if (images >= AVATAR_IMG_MAX_ENTRIES) { out[title] = rest; continue }
    const img = avatarImage(base, roots, avatarDir)
    if (img) {
      images++
      out[title] = { ...rest, img }
      if (!used) used = new Set()
      used.add(img.slice("avatars/".length))
    } else {
      out[title] = rest
    }
  }
  if (used) pruneOrphans(join(avatarDir, "avatars"), used)
  return out
}
