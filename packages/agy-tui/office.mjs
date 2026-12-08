import { createHash } from "node:crypto"
import zlib from "node:zlib"

export const OFFICE_LIMITS = Object.freeze({
  maxBytes: 50 * 2 ** 20,
  maxEntries: 5000,
  maxEntryBytes: 64 * 2 ** 20,
  maxTotalBytes: 128 * 2 ** 20,
  maxRatio: 200,
  ratioFloor: 2 ** 20,
  maxChars: 2_000_000,
  maxImages: 100,
  maxImageBytes: 10 * 2 ** 20,
})

export const IMAGE_LIMIT_DEFAULTS = Object.freeze({ perDoc: 100, perTurn: 200 })
export const IMAGE_LIMIT_OPTIONS = Object.freeze({ perDoc: "office_images_per_doc", perTurn: "images_per_turn" })
export const IMAGE_LIMIT_ENV = Object.freeze({ perDoc: "AGY_TUI_OFFICE_IMAGES_PER_DOC", perTurn: "AGY_TUI_IMAGES_PER_TURN" })

export class OfficeError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "OfficeError"
    this.code = code
  }
}

const LIMIT_MAX = 900

function limitValue(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 && value <= LIMIT_MAX ? value : null
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const number = Number(trimmed)
    return number >= 0 && number <= LIMIT_MAX ? number : null
  }
  return null
}

export function imageLimitsOf(env = process.env, { magpieOptions = {}, pluginOptions } = {}) {
  const pick = (key) => {
    for (const value of [env?.[IMAGE_LIMIT_ENV[key]], magpieOptions?.[IMAGE_LIMIT_OPTIONS[key]], pluginOptions?.[IMAGE_LIMIT_OPTIONS[key]]]) {
      const number = limitValue(value)
      if (number !== null) return number
    }
    return IMAGE_LIMIT_DEFAULTS[key]
  }
  return { perDoc: pick("perDoc"), perTurn: pick("perTurn") }
}

function corrupt(message) {
  return new OfficeError("corrupt", message || "the office package is malformed")
}

function tooLarge(message) {
  return new OfficeError("too_large", message || "the office package exceeds a size limit")
}

function bombError(message) {
  return new OfficeError("bomb", message || "a zip entry looks like a compression bomb")
}

function encryptedError(message) {
  return new OfficeError("encrypted", message || "the office package is encrypted")
}

function legacyError(message) {
  return new OfficeError("legacy", message || "this is an old binary office format")
}

function unsupportedError(message) {
  return new OfficeError("unsupported", message || "this office format is not supported")
}

const LOCAL_SIG = 0x04034b50
const CENTRAL_SIG = 0x02014b50
const EOCD_SIG = 0x06054b50
const ZIP64_EOCD_SIG = 0x06064b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

const KIND_LIMITS = Object.freeze({
  maxBytes: Infinity,
  maxEntries: 20000,
  maxEntryBytes: 2 * 2 ** 20,
  maxTotalBytes: 4 * 2 ** 20,
  maxRatio: 200,
  ratioFloor: 2 ** 20,
  maxChars: Infinity,
  maxImages: Infinity,
  maxImageBytes: Infinity,
})

function findEocd(bytes) {
  if (bytes.length < 22) return -1
  const stop = Math.max(0, bytes.length - 22 - 0xffff)
  for (let index = bytes.length - 22; index >= stop; index--) {
    if (bytes.readUInt32LE(index) !== EOCD_SIG) continue
    const commentLength = bytes.readUInt16LE(index + 20)
    if (index + 22 + commentLength <= bytes.length) return index
  }
  return -1
}

function zip64Values(extra, entry) {
  let cursor = 0
  while (cursor + 4 <= extra.length) {
    const id = extra.readUInt16LE(cursor)
    const size = extra.readUInt16LE(cursor + 2)
    const dataStart = cursor + 4
    if (dataStart + size > extra.length) break
    if (id === 0x0001) {
      let at = dataStart
      const take = () => {
        if (at + 8 > dataStart + size) return null
        const value = Number(extra.readBigUInt64LE(at))
        at += 8
        return value
      }
      if (entry.uncompressedSize === 0xffffffff) {
        const value = take()
        if (value === null) throw corrupt("a zip64 entry has no uncompressed size")
        entry.uncompressedSize = value
      }
      if (entry.compressedSize === 0xffffffff) {
        const value = take()
        if (value === null) throw corrupt("a zip64 entry has no compressed size")
        entry.compressedSize = value
      }
      if (entry.localOffset === 0xffffffff) {
        const value = take()
        if (value === null) throw corrupt("a zip64 entry has no local offset")
        entry.localOffset = value
      }
      break
    }
    cursor = dataStart + size
  }
}

function readCentralDirectory(bytes, limits) {
  const eocd = findEocd(bytes)
  if (eocd < 0) throw corrupt("the package is not a readable zip")
  let count = bytes.readUInt16LE(eocd + 10)
  let directorySize = bytes.readUInt32LE(eocd + 12)
  let directoryOffset = bytes.readUInt32LE(eocd + 16)
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    const locator = eocd - 20
    if (locator >= 0 && bytes.readUInt32LE(locator) === ZIP64_LOCATOR_SIG) {
      const at = Number(bytes.readBigUInt64LE(locator + 8))
      if (at + 56 > bytes.length || bytes.readUInt32LE(at) !== ZIP64_EOCD_SIG) throw corrupt("the zip64 end record is missing")
      count = Number(bytes.readBigUInt64LE(at + 32))
      directorySize = Number(bytes.readBigUInt64LE(at + 40))
      directoryOffset = Number(bytes.readBigUInt64LE(at + 48))
    }
  }
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(directoryOffset) || !Number.isSafeInteger(directorySize)) {
    throw corrupt("the zip directory has invalid sizes")
  }
  if (count > limits.maxEntries) throw tooLarge(`the package has ${count} entries; the limit is ${limits.maxEntries}`)
  if (directoryOffset < 0 || directoryOffset + directorySize > bytes.length) throw corrupt("the zip directory lies outside the package")
  const entries = new Map()
  let position = directoryOffset
  for (let index = 0; index < count; index++) {
    if (position + 46 > bytes.length || bytes.readUInt32LE(position) !== CENTRAL_SIG) {
      throw corrupt("the zip central directory is truncated")
    }
    const flags = bytes.readUInt16LE(position + 8)
    const method = bytes.readUInt16LE(position + 10)
    const nameLength = bytes.readUInt16LE(position + 28)
    const extraLength = bytes.readUInt16LE(position + 30)
    const commentLength = bytes.readUInt16LE(position + 32)
    const nameStart = position + 46
    const extraStart = nameStart + nameLength
    const end = extraStart + extraLength + commentLength
    if (end > bytes.length) throw corrupt("the zip central directory is truncated")
    const nameBytes = bytes.subarray(nameStart, extraStart)
    let name
    try {
      name = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes)
    } catch {
      name = nameBytes.toString("latin1")
    }
    const entry = {
      name,
      flags,
      method,
      compressedSize: bytes.readUInt32LE(position + 20),
      uncompressedSize: bytes.readUInt32LE(position + 24),
      localOffset: bytes.readUInt32LE(position + 42),
    }
    if (entry.compressedSize === 0xffffffff || entry.uncompressedSize === 0xffffffff || entry.localOffset === 0xffffffff) {
      zip64Values(bytes.subarray(extraStart, extraStart + extraLength), entry)
    }
    if (!Number.isSafeInteger(entry.compressedSize) || entry.compressedSize < 0
      || !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
      || !Number.isSafeInteger(entry.localOffset) || entry.localOffset < 0) {
      throw corrupt("a zip entry has invalid sizes")
    }
    entries.set(name, entry)
    position = end
  }
  return entries
}

function readEntryData(bytes, entry, limits, state) {
  if (entry.flags & 1) throw encryptedError(`the zip entry ${entry.name} is encrypted`)
  if (entry.method !== 0 && entry.method !== 8) throw unsupportedError(`the zip entry ${entry.name} uses compression method ${entry.method}`)
  const local = entry.localOffset
  if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== LOCAL_SIG) throw corrupt(`the zip entry ${entry.name} has no local header`)
  const nameLength = bytes.readUInt16LE(local + 26)
  const extraLength = bytes.readUInt16LE(local + 28)
  const start = local + 30 + nameLength + extraLength
  const end = start + entry.compressedSize
  if (start < 0 || end > bytes.length) throw corrupt(`the zip entry ${entry.name} lies outside the package`)
  const compressed = bytes.subarray(start, end)
  if (entry.uncompressedSize > limits.maxEntryBytes) {
    throw tooLarge(`the zip entry ${entry.name} declares ${entry.uncompressedSize} bytes; one entry may have ${limits.maxEntryBytes}`)
  }
  if (entry.uncompressedSize > limits.ratioFloor && entry.compressedSize > 0
    && entry.uncompressedSize / entry.compressedSize > limits.maxRatio) {
    throw bombError(`the zip entry ${entry.name} expands more than ${limits.maxRatio} times`)
  }
  let output
  if (entry.method === 0) {
    output = compressed
  } else {
    const remaining = limits.maxTotalBytes - state.total
    if (remaining <= 0) throw tooLarge("the package expands past the total limit")
    const ratioCap = Number.isFinite(limits.maxRatio)
      ? Math.max(limits.ratioFloor, compressed.length * limits.maxRatio) + 1
      : Infinity
    const cap = Math.min(limits.maxEntryBytes, remaining, ratioCap)
    try {
      output = zlib.inflateRawSync(compressed, { maxOutputLength: cap })
    } catch (error) {
      if (error?.code === "ERR_BUFFER_TOO_LARGE" || error?.code === "ERR_OUT_OF_RANGE") {
        if (compressed.length > 0 && cap > limits.ratioFloor && cap / compressed.length > limits.maxRatio) {
          throw bombError(`the zip entry ${entry.name} expands more than ${limits.maxRatio} times`)
        }
        throw tooLarge(`the zip entry ${entry.name} expands past a size limit`)
      }
      throw corrupt(`the zip entry ${entry.name} does not inflate`)
    }
  }
  if (output.length > limits.maxEntryBytes) throw tooLarge(`the zip entry ${entry.name} is larger than ${limits.maxEntryBytes} bytes`)
  if (output.length > limits.ratioFloor && compressed.length > 0 && output.length / compressed.length > limits.maxRatio) {
    throw bombError(`the zip entry ${entry.name} expands more than ${limits.maxRatio} times`)
  }
  state.total += output.length
  if (state.total > limits.maxTotalBytes) throw tooLarge("the package expands past the total limit")
  return output
}

function openZip(bytes, limits) {
  if (!Buffer.isBuffer(bytes)) throw corrupt("the office package is not a buffer")
  if (bytes.length > limits.maxBytes) throw tooLarge(`the package is ${bytes.length} bytes; the limit is ${limits.maxBytes}`)
  if (bytes.length < 4) throw corrupt("the office package is empty")
  const first = bytes.readUInt32LE(0)
  if (first !== LOCAL_SIG && first !== EOCD_SIG) throw corrupt("the office package is not a zip")
  const entries = readCentralDirectory(bytes, limits)
  const state = { total: 0 }
  const cache = new Map()
  return {
    has: (name) => entries.has(name),
    names: () => [...entries.keys()],
    read(name) {
      const entry = entries.get(name)
      if (!entry) return null
      if (cache.has(name)) return cache.get(name)
      const data = readEntryData(bytes, entry, limits, state)
      cache.set(name, data)
      return data
    },
  }
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" }
const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"])

function decodeEntities(value) {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X"
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return match
      try {
        return String.fromCodePoint(code)
      } catch {
        return match
      }
    }
    return Object.hasOwn(ENTITIES, body) ? ENTITIES[body] : match
  })
}

function skipDeclaration(text, start) {
  let depth = 0
  let quote = null
  for (let index = start; index < text.length; index++) {
    const character = text[index]
    if (depth > 0 && text.startsWith("<!--", index)) {
      const end = text.indexOf("-->", index + 4)
      if (end < 0) break
      index = end + 2
      continue
    }
    if (quote) {
      if (character === quote) quote = null
      continue
    }
    if (character === "\"" || character === "'") {
      quote = character
      continue
    }
    if (character === "[") {
      depth++
      continue
    }
    if (character === "]") {
      if (depth > 0) depth--
      continue
    }
    if (character === ">" && depth === 0) return index + 1
  }
  throw corrupt("an xml declaration is unterminated")
}

function findTagEnd(text, start) {
  let quote = null
  for (let index = start; index < text.length; index++) {
    const character = text[index]
    if (quote) {
      if (character === quote) quote = null
      continue
    }
    if (character === "\"" || character === "'") {
      quote = character
      continue
    }
    if (character === ">") return index
  }
  return -1
}

function parseTag(body) {
  let index = 0
  while (index < body.length && /\s/.test(body[index])) index++
  let start = index
  while (index < body.length && !/[\s/]/.test(body[index])) index++
  const name = body.slice(start, index)
  if (!name) throw corrupt("an xml tag has no name")
  const attrs = {}
  while (index < body.length) {
    while (index < body.length && /\s/.test(body[index])) index++
    if (index >= body.length) break
    start = index
    while (index < body.length && !/[\s=]/.test(body[index])) index++
    const attr = body.slice(start, index)
    if (!attr) break
    while (index < body.length && /\s/.test(body[index])) index++
    if (body[index] !== "=") {
      attrs[attr] = ""
      continue
    }
    index++
    while (index < body.length && /\s/.test(body[index])) index++
    const quote = body[index]
    if (quote !== "\"" && quote !== "'") throw corrupt(`the xml attribute ${attr} is unquoted`)
    index++
    const valueStart = index
    while (index < body.length && body[index] !== quote) index++
    if (index >= body.length) throw corrupt(`the xml attribute ${attr} is unterminated`)
    attrs[attr] = decodeEntities(body.slice(valueStart, index))
    index++
  }
  return { name, attrs }
}

function localOf(name) {
  const colon = name.indexOf(":")
  return colon < 0 ? name : name.slice(colon + 1)
}

function xmlParse(text, options = {}) {
  const html = options.html === true
  const root = { name: "#root", local: "#root", attrs: {}, children: [], parent: null }
  let current = root
  let index = 0
  while (index < text.length) {
    const lt = text.indexOf("<", index)
    if (lt < 0) {
      const tail = text.slice(index)
      if (tail) current.children.push(decodeEntities(tail))
      break
    }
    if (lt > index) current.children.push(decodeEntities(text.slice(index, lt)))
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4)
      if (end < 0) throw corrupt("an xml comment is unterminated")
      index = end + 3
      continue
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9)
      if (end < 0) throw corrupt("an xml CDATA section is unterminated")
      current.children.push(text.slice(lt + 9, end))
      index = end + 3
      continue
    }
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2)
      if (end < 0) throw corrupt("an xml processing instruction is unterminated")
      index = end + 2
      continue
    }
    if (text.startsWith("<!", lt)) {
      index = skipDeclaration(text, lt + 2)
      continue
    }
    if (text.startsWith("</", lt)) {
      const end = text.indexOf(">", lt + 2)
      if (end < 0) throw corrupt("an xml closing tag is unterminated")
      const name = text.slice(lt + 2, end).trim()
      if (html && VOID_ELEMENTS.has(localOf(name).toLowerCase())) {
        index = end + 1
        continue
      }
      let node = current
      while (node && node.local !== "#root" && node.name !== name && node.local !== localOf(name)) node = node.parent
      if (!node || node.local === "#root") throw corrupt(`unexpected xml closing tag ${name}`)
      current = node.parent
      index = end + 1
      continue
    }
    const end = findTagEnd(text, lt + 1)
    if (end < 0) throw corrupt("an xml tag is unterminated")
    let body = text.slice(lt + 1, end)
    const selfClosing = body.endsWith("/")
    if (selfClosing) body = body.slice(0, -1)
    const tag = parseTag(body)
    const node = { name: tag.name, local: localOf(tag.name), attrs: tag.attrs, children: [], parent: current }
    current.children.push(node)
    if (!selfClosing && !(html && VOID_ELEMENTS.has(node.local.toLowerCase()))) current = node
    index = end + 1
  }
  return root
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function xmlDecode(data) {
  if (!Buffer.isBuffer(data)) throw corrupt("an xml part is not a buffer")
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    return stripBom(new TextDecoder("utf-16le").decode(data.subarray(2)))
  }
  if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    return stripBom(new TextDecoder("utf-16be").decode(data.subarray(2)))
  }
  try {
    return stripBom(new TextDecoder("utf-8", { fatal: true }).decode(data))
  } catch {
    throw corrupt("an xml part is not valid UTF-8")
  }
}

function readXml(zip, name) {
  const data = zip.read(name)
  if (!data) throw corrupt(`the package is missing ${name}`)
  return xmlParse(xmlDecode(data))
}

function childOf(node, local) {
  if (!node || typeof node === "string") return null
  for (const child of node.children ?? []) {
    if (typeof child !== "string" && child.local === local) return child
  }
  return null
}

function alternateBranch(node) {
  if (!node || typeof node === "string" || node.local !== "AlternateContent") return null
  return childOf(node, "Choice") ?? childOf(node, "Fallback")
}

function childrenOf(node, local) {
  if (!node || typeof node === "string") return []
  return (node.children ?? []).filter((child) => typeof child !== "string" && child.local === local)
}

function findAll(node, local, out = []) {
  if (!node || typeof node === "string") return out
  for (const child of node.children ?? []) {
    if (typeof child === "string") continue
    if (child.local === local) out.push(child)
    findAll(child, local, out)
  }
  return out
}

function rawText(node) {
  if (typeof node === "string") return node
  let out = ""
  for (const child of node.children ?? []) out += rawText(child)
  return out
}

function visibleText(node) {
  if (typeof node === "string") return node
  if (node.local === "rPh" || node.local === "phoneticPr") return ""
  let out = ""
  for (const child of node.children ?? []) out += visibleText(child)
  return out
}

function dirOf(name) {
  const slash = name.lastIndexOf("/")
  return slash < 0 ? "" : name.slice(0, slash + 1)
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function partTarget(directory, target) {
  if (typeof target !== "string" || !target) return ""
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return target
  const clean = target.split("#")[0].split("?")[0].replace(/\\/g, "/")
  const combined = clean.startsWith("/") ? clean.slice(1) : directory + clean
  const parts = []
  for (const segment of combined.split("/")) {
    if (!segment || segment === ".") continue
    if (segment === "..") {
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  return parts.join("/")
}

function partRels(zip, partName) {
  const directory = dirOf(partName)
  const base = partName.slice(directory.length)
  const data = zip.read(`${directory}_rels/${base}.rels`)
  if (!data) return new Map()
  const doc = xmlParse(xmlDecode(data))
  const map = new Map()
  for (const rel of findAll(doc, "Relationship")) {
    const id = rel.attrs.Id ?? rel.attrs.id
    const target = rel.attrs.Target
    if (!id || !target) continue
    map.set(id, {
      target: partTarget(directory, target),
      type: rel.attrs.Type ?? "",
      external: String(rel.attrs.TargetMode ?? "").toLowerCase() === "external"
        || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//"),
    })
  }
  return map
}

function imageMime(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return null
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png"
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  if (bytes.length >= 6) {
    const head = bytes.toString("ascii", 0, 6)
    if (head === "GIF87a" || head === "GIF89a") return "image/gif"
  }
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp"
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp"
  if (bytes.length >= 4 && ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 0x2a))) return "image/tiff"
  return null
}

function makeImageSink(limits) {
  const images = []
  const imagesSkipped = []
  let imagesFound = 0
  return {
    add(bytes, name) {
      imagesFound++
      const index = imagesFound
      if (bytes.length > limits.maxImageBytes) {
        imagesSkipped.push({ index, reason: "too_large" })
        return index
      }
      const mime = imageMime(bytes)
      if (!mime) {
        imagesSkipped.push({ index, reason: "unsupported" })
        return index
      }
      if (images.length >= limits.maxImages) {
        imagesSkipped.push({ index, reason: "limit" })
        return index
      }
      images.push({ mime, bytes, name })
      return index
    },
    result() {
      return { images, imagesFound, imagesSkipped }
    },
  }
}

function imageIdsIn(node, out = []) {
  if (!node || typeof node === "string") return out
  const local = node.local
  if (local === "AlternateContent") {
    const branch = alternateBranch(node)
    if (branch) imageIdsIn(branch, out)
  } else if (local === "blip") {
    const id = node.attrs["r:embed"] ?? node.attrs.embed ?? node.attrs["r:link"]
    if (id) out.push(id)
  } else if (local === "imagedata") {
    const id = node.attrs["r:id"] ?? node.attrs["r:href"] ?? node.attrs.id ?? node.attrs.href
    if (id) out.push(id)
  } else {
    for (const child of node.children ?? []) imageIdsIn(child, out)
  }
  return out
}

function imageFromRel(ctx, id) {
  const rel = ctx.rels?.get(id)
  if (!rel || rel.external) return null
  const data = ctx.zip.read(rel.target) ?? ctx.zip.read(safeDecode(rel.target))
  if (!data) return null
  return { bytes: data, name: rel.target }
}

function markdownCell(value) {
  return String(value ?? "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim()
}

function gridMarkdown(rows, width, height) {
  if (width <= 0 || height <= 0) return ""
  const line = (row) => `| ${Array.from({ length: width }, (_, column) => markdownCell(rows[row]?.get(column) ?? "")).join(" | ")} |`
  const out = [line(0), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`]
  for (let row = 1; row < height; row++) out.push(line(row))
  return out.join("\n")
}

function docxInline(node, ctx) {
  let out = ""
  const visit = (item) => {
    if (typeof item === "string") return
    const local = item.local
    if (local === "AlternateContent") {
      const branch = alternateBranch(item)
      if (branch) visit(branch)
      return
    }
    if (local === "t" && item.name.startsWith("w:")) {
      out += rawText(item)
      return
    }
    if (local === "tab") {
      out += "\t"
      return
    }
    if (local === "br" || local === "cr") {
      out += "\n"
      return
    }
    if (local === "noBreakHyphen") {
      out += "-"
      return
    }
    if (local === "footnoteReference") {
      out += `[^${item.attrs["w:id"] ?? ""}]`
      return
    }
    if (local === "endnoteReference") {
      out += `[^e${item.attrs["w:id"] ?? ""}]`
      return
    }
    if (local === "commentReference") {
      out += `[comment ${item.attrs["w:id"] ?? ""}]`
      return
    }
    if (local === "drawing" || local === "pict" || local === "object") {
      for (const id of imageIdsIn(item)) {
        const found = imageFromRel(ctx, id)
        if (found) out += `[image ${ctx.images.add(found.bytes, found.name)}]`
      }
      return
    }
    if (local === "del" || local === "delText" || local === "instrText" || local === "pPr") return
    for (const child of item.children ?? []) visit(child)
  }
  for (const child of node.children ?? []) visit(child)
  return out
}

function docxParagraph(node, ctx) {
  const properties = childOf(node, "pPr")
  const style = childOf(properties, "pStyle")?.attrs["w:val"]
  let level = 0
  if (style) {
    const match = /^heading\s*([1-6])$/i.exec(style)
    if (match) level = Number(match[1])
    else if (/^title$/i.test(style)) level = 1
  }
  if (!level) {
    const outline = childOf(properties, "outlineLvl")?.attrs["w:val"]
    if (outline !== undefined && /^\d+$/.test(outline)) {
      const number = Number(outline)
      if (number >= 0 && number <= 5) level = number + 1
    }
  }
  let prefix = ""
  const numbering = childOf(properties, "numPr")
  if (level) prefix = `${"#".repeat(level)} `
  else if (numbering) {
    const rawLevel = childOf(numbering, "ilvl")?.attrs["w:val"] ?? "0"
    const depth = Math.min(8, Math.max(0, Number(rawLevel) || 0))
    prefix = `${"  ".repeat(depth)}- `
  }
  const text = docxInline(node, ctx).trim()
  return text === "" ? "" : `${prefix}${text}`
}

function docxTable(node, ctx) {
  const rows = []
  for (const row of childrenOf(node, "tr")) {
    const cells = []
    for (const cell of childrenOf(row, "tc")) {
      const parts = []
      for (const child of cell.children ?? []) {
        if (typeof child === "string") continue
        if (child.local === "p") parts.push(docxParagraph(child, ctx))
        else if (child.local === "tbl") {
          const nested = docxTable(child, ctx)
          if (nested) parts.push(nested.replace(/\n/g, " "))
        }
      }
      cells.push(parts.filter((value) => value !== "").join(" "))
    }
    if (cells.length) rows.push(cells)
  }
  const width = Math.max(0, ...rows.map((row) => row.length))
  if (!rows.length || width === 0) return ""
  const header = Array.from({ length: width }, (_, index) => markdownCell(rows[0][index] ?? ""))
  const out = [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`]
  for (const row of rows.slice(1)) {
    const cells = Array.from({ length: width }, (_, index) => markdownCell(row[index] ?? ""))
    out.push(`| ${cells.join(" | ")} |`)
  }
  return out.join("\n")
}

function docxBlocks(node, ctx) {
  const lines = []
  for (const child of node.children ?? []) {
    if (typeof child === "string") continue
    if (child.local === "AlternateContent") {
      const branch = alternateBranch(child)
      if (branch) lines.push(...docxBlocks(branch, ctx))
    } else if (child.local === "p") {
      const text = docxParagraph(child, ctx)
      if (text !== "") lines.push(text)
    } else if (child.local === "tbl") {
      const table = docxTable(child, ctx)
      if (table) {
        if (lines.length && lines[lines.length - 1] !== "") lines.push("")
        lines.push(table, "")
      }
    } else if (["body", "hdr", "ftr", "footnote", "comment", "sdt", "sdtContent", "ins", "smartTag"].includes(child.local)) {
      lines.push(...docxBlocks(child, ctx))
    }
  }
  return lines
}

function docxParts(zip, prefix) {
  return zip.names()
    .filter((name) => new RegExp(`^word/${prefix}\\d+\\.xml$`).test(name))
    .sort((left, right) => Number(left.match(/\d+/)[0]) - Number(right.match(/\d+/)[0]))
}

function docxNoteLines(zip, partName, images, kind) {
  if (!zip.has(partName)) return []
  const doc = readXml(zip, partName)
  const ctx = { zip, rels: partRels(zip, partName), images }
  const lines = []
  for (const note of findAll(doc, kind)) {
    const id = note.attrs["w:id"]
    if (id === undefined || ((kind === "footnote" || kind === "endnote") && (id === "-1" || id === "0"))) continue
    const text = docxBlocks(note, ctx).join(" ").replace(/\s+/g, " ").trim()
    if (!text) continue
    if (kind === "footnote") lines.push(`[^${id}]: ${text}`)
    else if (kind === "endnote") lines.push(`[^e${id}]: ${text}`)
    else lines.push(`[comment ${id}${note.attrs["w:author"] ? ` by ${note.attrs["w:author"]}` : ""}]: ${text}`)
  }
  return lines
}

function docxToText(zip, limits, images) {
  const doc = readXml(zip, "word/document.xml")
  const body = findAll(doc, "body")[0] ?? doc
  const lines = []
  for (const part of docxParts(zip, "header")) {
    const ctx = { zip, rels: partRels(zip, part), images }
    const text = docxBlocks(readXml(zip, part), ctx)
    if (text.length) lines.push("[header]", ...text, "")
  }
  const bodyCtx = { zip, rels: partRels(zip, "word/document.xml"), images }
  lines.push(...docxBlocks(body, bodyCtx))
  const notes = docxNoteLines(zip, "word/footnotes.xml", images, "footnote")
  if (notes.length) lines.push("", "[footnotes]", ...notes, "")
  const endnotes = docxNoteLines(zip, "word/endnotes.xml", images, "endnote")
  if (endnotes.length) lines.push("", "[endnotes]", ...endnotes, "")
  const comments = docxNoteLines(zip, "word/comments.xml", images, "comment")
  if (comments.length) lines.push("", "[comments]", ...comments, "")
  for (const part of docxParts(zip, "footer")) {
    const ctx = { zip, rels: partRels(zip, part), images }
    const text = docxBlocks(readXml(zip, part), ctx)
    if (text.length) lines.push("[footer]", ...text, "")
  }
  return { text: lines.join("\n"), notes: [] }
}

function colIndex(letters) {
  let value = 0
  for (const character of letters.toUpperCase()) {
    const code = character.charCodeAt(0) - 64
    if (code < 1 || code > 26) return 0
    value = value * 26 + code
  }
  return value - 1
}

function excelDate(raw) {
  const serial = Number(raw)
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return raw
  const date = new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 86400000))
  if (Number.isNaN(date.getTime())) return raw
  const iso = date.toISOString()
  return Number.isInteger(serial) ? iso.slice(0, 10) : iso.replace(/\.000Z$/, "Z")
}

function xlsxStyles(zip) {
  if (!zip.has("xl/styles.xml")) return { dateAt: () => false }
  const doc = readXml(zip, "xl/styles.xml")
  const custom = new Map()
  for (const format of findAll(doc, "numFmt")) custom.set(Number(format.attrs.numFmtId), format.attrs.formatCode ?? "")
  const cellFormats = findAll(doc, "cellXfs")[0]
  const formats = []
  if (cellFormats) {
    for (const format of childrenOf(cellFormats, "xf")) formats.push(Number(format.attrs.numFmtId ?? 0))
  }
  const dateCode = (code) => {
    if (!code) return false
    const stripped = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "")
    return /[ymdhs]/i.test(stripped) && !/^\s*general\s*$/i.test(stripped)
  }
  return {
    dateAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= formats.length) return false
      const id = formats[index]
      if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47)) return true
      return custom.has(id) && dateCode(custom.get(id))
    },
  }
}

function xlsxCellValue(cell, shared, styles) {
  const type = cell.attrs.t ?? "n"
  const valueNode = childOf(cell, "v")
  const formulaNode = childOf(cell, "f")
  const raw = valueNode ? rawText(valueNode).trim() : ""
  let value = ""
  if (type === "s") value = shared[Number(raw)] ?? ""
  else if (type === "b") value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw
  else if (type === "inlineStr") value = visibleText(childOf(cell, "is") ?? cell).trim()
  else if (type === "d") value = raw
  else if (type === "e" || type === "str") value = raw
  else if (raw !== "" && styles.dateAt(Number(cell.attrs.s ?? -1))) value = excelDate(raw)
  else value = raw
  if (formulaNode) {
    const formula = rawText(formulaNode).trim().replace(/^=/, "")
    if (formula) value = value === "" ? `=${formula}` : `${value} (=${formula})`
  }
  return value
}

function xlsxSheetTable(zip, partName, shared, styles) {
  const doc = readXml(zip, partName)
  const sheetData = findAll(doc, "sheetData")[0]
  if (!sheetData) return ""
  const rows = []
  let lastRow = -1
  let lastColumn = -1
  for (const row of childrenOf(sheetData, "row")) {
    const rowIndex = Number(row.attrs.r ?? (rows.length + 1)) - 1
    if (!Number.isInteger(rowIndex) || rowIndex < 0) continue
    if (rowIndex >= 20000) continue
    let sequence = 0
    for (const cell of childrenOf(row, "c")) {
      let column = sequence
      if (cell.attrs.r) {
        const match = /^([A-Za-z]+)\d+$/.exec(cell.attrs.r)
        if (match) column = colIndex(match[1])
      }
      sequence = column + 1
      if (column < 0 || column >= 1024) continue
      if (!rows[rowIndex]) rows[rowIndex] = new Map()
      rows[rowIndex].set(column, xlsxCellValue(cell, shared, styles))
      if (rowIndex > lastRow) lastRow = rowIndex
      if (column > lastColumn) lastColumn = column
    }
  }
  while (lastRow >= 0) {
    const row = rows[lastRow]
    let any = false
    if (row) {
      for (const value of row.values()) {
        if (String(value).trim() !== "") {
          any = true
          break
        }
      }
    }
    if (any) break
    lastRow--
  }
  while (lastColumn >= 0) {
    let any = false
    for (let row = 0; row <= lastRow; row++) {
      if (String(rows[row]?.get(lastColumn) ?? "").trim() !== "") {
        any = true
        break
      }
    }
    if (any) break
    lastColumn--
  }
  return gridMarkdown(rows, lastColumn + 1, lastRow + 1)
}

function xlsxSheetImages(zip, partName, images) {
  const rels = partRels(zip, partName)
  const lines = []
  for (const rel of rels.values()) {
    if (rel.external || !(/drawing$/i.test(rel.type) || /\/drawings\/drawing\d+\.xml$/.test(rel.target))) continue
    const data = zip.read(rel.target)
    if (!data) continue
    const doc = xmlParse(xmlDecode(data))
    const ctx = { zip, rels: partRels(zip, rel.target), images }
    for (const id of imageIdsIn(doc)) {
      const found = imageFromRel(ctx, id)
      if (found) lines.push(`[image ${images.add(found.bytes, found.name)}]`)
    }
  }
  return lines
}

function xlsxToText(zip, limits, images) {
  const workbook = readXml(zip, "xl/workbook.xml")
  const rels = partRels(zip, "xl/workbook.xml")
  const sheets = []
  for (const node of findAll(workbook, "sheet")) {
    const name = node.attrs.name ?? `Sheet${sheets.length + 1}`
    const id = node.attrs["r:id"] ?? node.attrs.id
    const rel = rels.get(id)
    if (rel && !rel.external) sheets.push({ name, target: rel.target })
  }
  if (!sheets.length) {
    for (const name of zip.names()
      .filter((item) => /^xl\/worksheets\/sheet\d+\.xml$/.test(item))
      .sort((left, right) => slideNumber(left) - slideNumber(right))) {
      sheets.push({ name: name.slice(name.lastIndexOf("/") + 1), target: name })
    }
  }
  const shared = []
  if (zip.has("xl/sharedStrings.xml")) {
    const doc = readXml(zip, "xl/sharedStrings.xml")
    for (const item of findAll(doc, "si")) shared.push(visibleText(item))
  }
  const styles = xlsxStyles(zip)
  const lines = []
  for (const sheet of sheets) {
    if (lines.length) lines.push("")
    lines.push(`## ${sheet.name}`)
    const table = xlsxSheetTable(zip, sheet.target, shared, styles)
    lines.push(table || "(empty)")
    const pictures = xlsxSheetImages(zip, sheet.target, images)
    if (pictures.length) lines.push("", ...pictures)
  }
  return { text: lines.join("\n"), notes: [] }
}

function slideNumber(name) {
  const match = /(\d+)\.xml$/.exec(name)
  return match ? Number(match[1]) : 0
}

function pptxText(doc, ctx) {
  const lines = []
  let buffer = ""
  const flush = () => {
    const text = buffer.trim()
    if (text) lines.push(text)
    buffer = ""
  }
  const visit = (node) => {
    if (typeof node === "string") return
    const local = node.local
    if (local === "AlternateContent") {
      const branch = alternateBranch(node)
      if (branch) visit(branch)
      return
    }
    if (local === "p") {
      flush()
      for (const child of node.children ?? []) visit(child)
      flush()
      return
    }
    if (local === "t" && node.name.startsWith("a:")) {
      buffer += rawText(node)
      return
    }
    if (local === "br") {
      flush()
      return
    }
    if (local === "blip") {
      for (const id of imageIdsIn(node)) {
        const found = imageFromRel(ctx, id)
        if (found) {
          flush()
          lines.push(`[image ${ctx.images.add(found.bytes, found.name)}]`)
        }
      }
      return
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(doc)
  flush()
  return lines.join("\n")
}

function notesTarget(rels) {
  for (const rel of rels.values()) {
    if (rel.external) continue
    if (/notesSlide/i.test(rel.type) || /notesSlides\/notesSlide\d+\.xml$/i.test(rel.target)) return rel.target
  }
  return null
}

function pptxToText(zip, limits, images) {
  const presentation = readXml(zip, "ppt/presentation.xml")
  const rels = partRels(zip, "ppt/presentation.xml")
  const slides = []
  for (const node of findAll(presentation, "sldId")) {
    const id = node.attrs["r:id"] ?? node.attrs.id
    const rel = rels.get(id)
    if (rel && !rel.external) slides.push(rel.target)
  }
  if (!slides.length) {
    slides.push(...zip.names().filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((left, right) => slideNumber(left) - slideNumber(right)))
  }
  const lines = []
  slides.forEach((part, index) => {
    if (lines.length) lines.push("")
    lines.push(`[slide ${index + 1}]`)
    const ctx = { zip, rels: partRels(zip, part), images }
    const text = pptxText(readXml(zip, part), ctx)
    if (text) lines.push(text)
    const notes = notesTarget(ctx.rels)
    if (notes) {
      const notesCtx = { zip, rels: partRels(zip, notes), images }
      const notesText = pptxText(readXml(zip, notes), notesCtx)
      if (notesText) lines.push("Notes:", notesText)
    }
  })
  return { text: lines.join("\n"), notes: [] }
}

function odfBody(zip) {
  const doc = readXml(zip, "content.xml")
  return findAll(doc, "body")[0] ?? doc
}

function odfImage(ctx, href) {
  if (typeof href !== "string" || !href) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return null
  const target = partTarget("", href)
  const data = ctx.zip.read(target) ?? ctx.zip.read(safeDecode(target))
  if (!data) return null
  return { bytes: data, name: target }
}

function odfInline(node, ctx) {
  let out = ""
  const visit = (item) => {
    if (typeof item === "string") {
      out += item
      return
    }
    const local = item.local
    if (local === "image") {
      const href = item.attrs["xlink:href"] ?? item.attrs.href
      const found = odfImage(ctx, href)
      if (found) out += `[image ${ctx.images.add(found.bytes, found.name)}]`
      return
    }
    if (local === "tab") {
      out += "\t"
      return
    }
    if (local === "line-break") {
      out += "\n"
      return
    }
    if (local === "s") {
      const count = Number(item.attrs["text:c"] ?? 1)
      out += " ".repeat(Number.isFinite(count) && count > 0 ? Math.min(count, 1000) : 1)
      return
    }
    for (const child of item.children ?? []) visit(child)
  }
  for (const child of node.children ?? []) visit(child)
  return out
}

function odfCellValue(cell, ctx) {
  const type = cell.attrs["office:value-type"]
  let value = ""
  if (type === "float" || type === "currency" || type === "percentage") value = cell.attrs["office:value"] ?? ""
  else if (type === "boolean") {
    const raw = String(cell.attrs["office:boolean-value"] ?? "").toLowerCase()
    value = raw === "true" ? "TRUE" : raw === "false" ? "FALSE" : raw
  } else if (type === "date") value = cell.attrs["office:date-value"] ?? ""
  else {
    value = childrenOf(cell, "p").map((paragraph) => odfInline(paragraph, ctx).trim()).filter(Boolean).join(" ")
    if (!value) value = cell.attrs["office:string-value"] ?? odfInline(cell, ctx).trim()
  }
  const formula = cell.attrs["table:formula"]
  if (formula) {
    const clean = String(formula).replace(/^of:/i, "").replace(/^=/, "")
    value = value === "" ? `=${clean}` : `${value} (=${clean})`
  }
  return value
}

function odfRows(node, out = []) {
  for (const child of node.children ?? []) {
    if (typeof child === "string") continue
    if (child.local === "table-row") out.push(child)
    else if (["table-header-rows", "table-row-group", "table-rows"].includes(child.local)) odfRows(child, out)
  }
  return out
}

function odfTable(table, ctx) {
  const rows = []
  for (const row of odfRows(table)) {
    const repeat = Math.min(1000, Math.max(1, Number(row.attrs["table:number-rows-repeated"] ?? 1) || 1))
    const cells = []
    for (const cell of row.children ?? []) {
      if (typeof cell === "string" || (cell.local !== "table-cell" && cell.local !== "covered-table-cell")) continue
      const columns = Math.min(1000, Math.max(1, Number(cell.attrs["table:number-columns-repeated"] ?? 1) || 1))
      const value = odfCellValue(cell, ctx)
      for (let count = 0; count < columns; count++) cells.push(value)
    }
    for (let count = 0; count < repeat; count++) rows.push(cells)
    if (rows.length >= 20000) break
  }
  let lastRow = rows.length - 1
  while (lastRow >= 0 && rows[lastRow].every((value) => String(value).trim() === "")) lastRow--
  let lastColumn = -1
  for (let row = 0; row <= lastRow; row++) lastColumn = Math.max(lastColumn, rows[row].length - 1)
  while (lastColumn >= 0 && rows.slice(0, lastRow + 1).every((row) => String(row[lastColumn] ?? "").trim() === "")) lastColumn--
  if (lastRow < 0 || lastColumn < 0) return ""
  const grid = rows.map((row) => new Map(row.map((value, index) => [index, value])))
  return gridMarkdown(grid, lastColumn + 1, lastRow + 1)
}

function odfList(node, ctx, depth) {
  const lines = []
  for (const item of childrenOf(node, "list-item")) {
    const parts = []
    for (const child of item.children ?? []) {
      if (typeof child === "string") continue
      if (child.local === "p" || child.local === "h") {
        const text = odfInline(child, ctx).trim()
        if (text) parts.push(text)
      } else if (child.local === "list") {
        lines.push(...odfList(child, ctx, depth + 1))
      }
    }
    if (parts.length) lines.push(`${"  ".repeat(depth)}- ${parts.join(" ")}`)
  }
  return lines
}

function odfTextBlocks(node, ctx, lines) {
  for (const child of node.children ?? []) {
    if (typeof child === "string") continue
    const local = child.local
    if (local === "h") {
      const raw = Number(child.attrs["text:outline-level"] ?? child.attrs["outline-level"] ?? 1)
      const level = Math.min(6, Math.max(1, Number.isFinite(raw) ? raw : 1))
      const text = odfInline(child, ctx).trim()
      if (text) lines.push(`${"#".repeat(level)} ${text}`)
    } else if (local === "p") {
      const text = odfInline(child, ctx).trim()
      if (text) lines.push(text)
    } else if (local === "list") {
      lines.push(...odfList(child, ctx, 0))
    } else if (local === "table") {
      const table = odfTable(child, ctx)
      if (table) {
        if (lines.length && lines[lines.length - 1] !== "") lines.push("")
        lines.push(table, "")
      }
    } else if (local === "image") {
      const href = child.attrs["xlink:href"] ?? child.attrs.href
      const found = odfImage(ctx, href)
      if (found) lines.push(`[image ${ctx.images.add(found.bytes, found.name)}]`)
    } else if (local === "notes") {
      continue
    } else if (child.children?.length) {
      odfTextBlocks(child, ctx, lines)
    }
  }
}

function odtToText(zip, limits, images) {
  const body = odfBody(zip)
  const text = childOf(body, "text") ?? body
  const ctx = { zip, images }
  const lines = []
  odfTextBlocks(text, ctx, lines)
  return { text: lines.join("\n"), notes: [] }
}

function odsToText(zip, limits, images) {
  const body = odfBody(zip)
  const spreadsheet = childOf(body, "spreadsheet") ?? body
  const ctx = { zip, images }
  const lines = []
  let count = 0
  for (const table of childrenOf(spreadsheet, "table")) {
    count++
    if (lines.length) lines.push("")
    lines.push(`## ${table.attrs["table:name"] ?? `Sheet ${count}`}`)
    const markdown = odfTable(table, ctx)
    lines.push(markdown || "(empty)")
  }
  return { text: lines.join("\n"), notes: [] }
}

function odpToText(zip, limits, images) {
  const body = odfBody(zip)
  const presentation = childOf(body, "presentation") ?? body
  const ctx = { zip, images }
  const lines = []
  let count = 0
  for (const page of childrenOf(presentation, "page")) {
    count++
    if (lines.length) lines.push("")
    lines.push(`[slide ${count}]`)
    const pageLines = []
    odfTextBlocks(page, ctx, pageLines)
    lines.push(...pageLines)
    const notes = findAll(page, "notes")[0]
    if (notes) {
      const noteLines = []
      odfTextBlocks(notes, ctx, noteLines)
      if (noteLines.length) lines.push("Notes:", ...noteLines)
    }
  }
  return { text: lines.join("\n"), notes: [] }
}

function epubImage(ctx, source) {
  if (typeof source !== "string" || !source) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(source) || source.startsWith("//")) return null
  const target = partTarget(ctx.base, source)
  const data = ctx.zip.read(target) ?? ctx.zip.read(safeDecode(target))
  if (!data) return null
  return { bytes: data, name: target }
}

function epubInline(node, ctx) {
  let out = ""
  const visit = (item) => {
    if (typeof item === "string") {
      out += item.replace(/\s+/g, " ")
      return
    }
    const local = item.local.toLowerCase()
    if (local === "script" || local === "style") return
    if (local === "br") {
      out += "\n"
      return
    }
    if (local === "img" || local === "image") {
      const source = item.attrs.src ?? item.attrs["xlink:href"] ?? item.attrs.href
      const found = epubImage(ctx, source)
      if (found) out += `[image ${ctx.images.add(found.bytes, found.name)}]`
      return
    }
    for (const child of item.children ?? []) visit(child)
  }
  for (const child of node.children ?? []) visit(child)
  return out.replace(/[ \t]+/g, " ")
}

function epubBlocks(node, ctx, lines) {
  for (const child of node.children ?? []) {
    if (typeof child === "string") {
      const text = child.trim()
      if (text) lines.push(text)
      continue
    }
    const local = child.local.toLowerCase()
    if (local === "script" || local === "style" || local === "head") continue
    if (/^h[1-6]$/.test(local)) {
      const text = epubInline(child, ctx).trim()
      if (text) lines.push(`${"#".repeat(Number(local[1]))} ${text}`)
    } else if (local === "p") {
      const text = epubInline(child, ctx).trim()
      if (text) lines.push(text)
    } else if (local === "li") {
      const text = epubInline(child, ctx).trim()
      if (text) lines.push(`- ${text}`)
    } else if (local === "img" || local === "image") {
      const source = child.attrs.src ?? child.attrs["xlink:href"] ?? child.attrs.href
      const found = epubImage(ctx, source)
      if (found) lines.push(`[image ${ctx.images.add(found.bytes, found.name)}]`)
    } else if (child.children?.length) {
      epubBlocks(child, ctx, lines)
    }
  }
}

function epubToText(zip, limits, images) {
  const container = readXml(zip, "META-INF/container.xml")
  const rootfile = findAll(container, "rootfile")[0]
  const opfPath = rootfile?.attrs["full-path"] ?? rootfile?.attrs.fullpath
  if (!opfPath) throw corrupt("the epub has no rootfile")
  const opf = readXml(zip, opfPath)
  const manifest = new Map()
  for (const item of findAll(opf, "item")) {
    if (item.attrs.id && item.attrs.href) manifest.set(item.attrs.id, partTarget(dirOf(opfPath), item.attrs.href))
  }
  const spine = []
  for (const itemref of findAll(opf, "itemref")) {
    const target = manifest.get(itemref.attrs.idref)
    if (target) spine.push(target)
  }
  if (!spine.length) {
    spine.push(...zip.names().filter((name) => /\.x?html?$/i.test(name)).sort())
  }
  const lines = []
  for (const part of spine) {
    const data = zip.read(part) ?? zip.read(safeDecode(part))
    if (!data) continue
    const doc = xmlParse(xmlDecode(data), { html: true })
    const ctx = { zip, base: dirOf(part), images }
    const body = findAll(doc, "body")[0] ?? doc
    const blockLines = []
    epubBlocks(body, ctx, blockLines)
    if (!blockLines.length) continue
    if (lines.length) lines.push("")
    lines.push(...blockLines)
  }
  return { text: lines.join("\n"), notes: [] }
}

function normalizeLimits(limits) {
  const out = { ...OFFICE_LIMITS }
  if (!limits || typeof limits !== "object") return out
  for (const key of Object.keys(OFFICE_LIMITS)) {
    const value = limits[key]
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) out[key] = Math.floor(value)
  }
  return out
}

function finishResult(text, collected, limits) {
  const notes = [...collected.notes]
  let output = String(text ?? "").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
  let truncated = false
  if (output.length > limits.maxChars) {
    truncated = true
    const suffix = "\n[text truncated]"
    if (limits.maxChars <= suffix.length) output = output.slice(0, limits.maxChars)
    else output = output.slice(0, limits.maxChars - suffix.length) + suffix
    notes.push(`text truncated at ${limits.maxChars} characters`)
  }
  for (const skipped of collected.imagesSkipped) {
    if (skipped.reason === "too_large") notes.push(`image ${skipped.index} skipped: larger than ${limits.maxImageBytes} bytes`)
    else if (skipped.reason === "unsupported") notes.push(`image ${skipped.index} skipped: unsupported format`)
    else if (skipped.reason === "limit") notes.push(`image ${skipped.index} skipped: image limit`)
  }
  return {
    text: output,
    images: collected.images,
    imagesFound: collected.imagesFound,
    imagesSkipped: collected.imagesSkipped,
    truncated,
    notes,
  }
}

const CACHE_MAX = 32
const cache = new Map()

function cacheKey(bytes, kind, limits) {
  return `${createHash("sha256").update(bytes).digest("hex")}:${kind}:${JSON.stringify(limits)}`
}

function cacheGet(key) {
  if (!cache.has(key)) return null
  const value = cache.get(key)
  cache.delete(key)
  cache.set(key, value)
  return value
}

function cacheSet(key, value) {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
}

export function officeToText(bytes, kind, limits = OFFICE_LIMITS) {
  if (!Buffer.isBuffer(bytes)) throw corrupt("the office package is not a buffer")
  const bounded = normalizeLimits(limits)
  const key = cacheKey(bytes, kind, bounded)
  const cached = cacheGet(key)
  if (cached) return cached
  try {
    if (kind === "legacy") throw legacyError()
    if (kind === "encrypted") throw encryptedError()
    if (!["docx", "xlsx", "pptx", "odt", "ods", "odp", "epub"].includes(kind)) {
      throw unsupportedError(`unknown office kind: ${kind}`)
    }
    const zip = openZip(bytes, bounded)
    const images = makeImageSink(bounded)
    let converted
    if (kind === "docx") converted = docxToText(zip, bounded, images)
    else if (kind === "xlsx") converted = xlsxToText(zip, bounded, images)
    else if (kind === "pptx") converted = pptxToText(zip, bounded, images)
    else if (kind === "odt") converted = odtToText(zip, bounded, images)
    else if (kind === "ods") converted = odsToText(zip, bounded, images)
    else if (kind === "odp") converted = odpToText(zip, bounded, images)
    else converted = epubToText(zip, bounded, images)
    const collected = { ...images.result(), notes: converted.notes ?? [] }
    const result = finishResult(converted.text, collected, bounded)
    cacheSet(key, result)
    return result
  } catch (error) {
    if (error instanceof OfficeError) throw error
    throw corrupt(error instanceof Error ? error.message : String(error))
  }
}

const EXTENSION_KIND = Object.freeze({
  docx: "docx", docm: "docx", dotx: "docx", dotm: "docx",
  xlsx: "xlsx", xlsm: "xlsx", xltx: "xlsx", xltm: "xlsx",
  pptx: "pptx", pptm: "pptx", potx: "pptx", potm: "pptx",
  odt: "odt", ods: "ods", odp: "odp", epub: "epub",
})

function mimeKindOf(value) {
  if (typeof value !== "string") return null
  const mime = value.toLowerCase().split(";")[0].trim()
  if (mime === "application/epub+zip") return "epub"
  if (mime === "application/vnd.oasis.opendocument.text") return "odt"
  if (mime === "application/vnd.oasis.opendocument.spreadsheet") return "ods"
  if (mime === "application/vnd.oasis.opendocument.presentation") return "odp"
  if (mime.includes("wordprocessingml") || mime === "application/vnd.ms-word.document.macroenabled.12") return "docx"
  if (mime.includes("spreadsheetml") || mime === "application/vnd.ms-excel.sheet.macroenabled.12") return "xlsx"
  if (mime.includes("presentationml") || mime === "application/vnd.ms-powerpoint.presentation.macroenabled.12") return "pptx"
  return null
}

function extensionKind(title) {
  if (typeof title !== "string") return null
  const match = /\.([a-z0-9]+)\s*$/i.exec(title.trim())
  return match ? (EXTENSION_KIND[match[1].toLowerCase()] ?? null) : null
}

function smallText(zip, name, max = 4096) {
  try {
    const data = zip.read(name)
    if (!data || data.length > max) return null
    return stripBom(data.toString("utf8")).trim()
  } catch {
    return null
  }
}

function zipKind(bytes) {
  let zip
  try {
    zip = openZip(bytes, KIND_LIMITS)
  } catch {
    return null
  }
  const mimetype = smallText(zip, "mimetype", 200)
  const fromMime = mimeKindOf(mimetype)
  if (fromMime) return fromMime
  if (zip.has("META-INF/container.xml")) return "epub"
  if (zip.has("word/document.xml")) return "docx"
  if (zip.has("xl/workbook.xml")) return "xlsx"
  if (zip.has("ppt/presentation.xml")) return "pptx"
  if (zip.has("[Content_Types].xml")) {
    const types = smallText(zip, "[Content_Types].xml", 2 * 2 ** 20)
    if (types) {
      if (/wordprocessingml/i.test(types) || /\/word\/document\.xml/i.test(types)) return "docx"
      if (/spreadsheetml/i.test(types) || /\/xl\/workbook\.xml/i.test(types)) return "xlsx"
      if (/presentationml/i.test(types) || /\/ppt\/presentation\.xml/i.test(types)) return "pptx"
    }
  }
  const content = smallText(zip, "content.xml", 2 * 2 ** 20)
  if (content) {
    if (/opendocument\.text/.test(content)) return "odt"
    if (/opendocument\.spreadsheet/.test(content)) return "ods"
    if (/opendocument\.presentation/.test(content)) return "odp"
  }
  return null
}

function ooxmlKind(kind) {
  return kind === "docx" || kind === "xlsx" || kind === "pptx"
}

export function officeKindOf({ mediaType, title, bytes } = {}) {
  if (Buffer.isBuffer(bytes) && bytes.length >= 8 && bytes.subarray(0, 8).equals(OLE_MAGIC)) {
    const hasEncryption = bytes.includes(Buffer.from("EncryptionInfo", "utf16le"))
      || bytes.includes(Buffer.from("EncryptedPackage", "utf16le"))
    const declared = mimeKindOf(mediaType)
    const extension = extensionKind(title)
    if (hasEncryption || ooxmlKind(declared) || ooxmlKind(extension)) return "encrypted"
    return "legacy"
  }
  if (Buffer.isBuffer(bytes) && bytes.length >= 4) {
    const first = bytes.readUInt32LE(0)
    if (first === LOCAL_SIG || first === EOCD_SIG) {
      const kind = zipKind(bytes)
      if (kind) return kind
    }
  }
  return mimeKindOf(mediaType) ?? extensionKind(title) ?? null
}
