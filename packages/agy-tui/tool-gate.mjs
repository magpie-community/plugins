// agy's PreToolUse hook for a session on agy's default agent (default-agent.mjs).
// Shares its strict path-decoding and argument-key validation model with
// packages/agy-cli/tool-gate.mjs (spilledReadAllowed), adapted here for:
// - --pdf-dir=<dir>: read_file / view_file allowed ONLY for regular, non-symlink,
//   single-link (<64-hex-sha256>.<pdf|office-ext|audio-ext>) files directly inside
//   that directory, with validated DocumentOptions / SpreadsheetOptions /
//   AudioOptions.
// - --image-dir=<dir>: isolated image generation sessions; allows ONLY
//   read_file / view_file on regular, non-symlink, single-link files inside
//   that directory, invoke_subagent strictly for "image-generator", and
//   generate_image whose ImagePaths (if present) are all valid files inside
//   that directory.
// Any other call is denied.
import fs from "node:fs"
import path from "node:path"
import { strangersPath } from "./unc.mjs"

const SAFE_STAGED_NAME = /^[0-9a-f]{64}\.(?:pdf|docx|xlsx|pptx|doc|xls|ppt|odt|ods|odp|wav|mp3|aac|ogg|opus|flac|m4a)$/
const PAGE_DOC_EXTS = new Set(["pdf", "docx", "doc", "pptx", "ppt", "odt", "odp"])
const SPREADSHEET_EXTS = new Set(["xlsx", "xls", "ods"])
const AUDIO_EXTS = new Set(["wav", "mp3", "aac", "ogg", "opus", "flac", "m4a"])
const MAX_DOC_PAGE = 10_000
const MAX_SHEET_INDEX = 1_000
const READ_PATH_KEYS = new Set(["Path", "AbsolutePath", "FilePath", "TargetFile", "path", "file_path", "file"])
const READ_META_INT_KEYS = new Set(["StartLine", "EndLine", "ByteOffset"])
const READ_META_STR_KEYS = new Set(["toolSummary"])
const SUBAGENT_NAME_KEYS = ["SubagentName", "subagent_name", "AgentName", "agent_name", "TypeName", "type_name", "subagent", "agent", "name"]
const IMAGE_RESOLUTION_VALUES = new Set(["low", "medium", "high"])
const DOC_CONTENT_LAYERS = new Set(["page_image", "page_text"])
const SHEET_CONTENT_LAYERS = new Set(["data", "formulas", "visual"])

function isPlainObject(val) {
  return val !== null && typeof val === "object" && !Array.isArray(val) && Object.getPrototypeOf(val) === Object.prototype
}

function isValidLayers(val, allowed, maxLen) {
  return Array.isArray(val) && val.length >= 1 && val.length <= maxLen && val.every((x) => typeof x === "string" && allowed.has(x))
}

function isSafeDocumentOptions(val) {
  if (val === undefined) return true
  if (!isPlainObject(val)) return false
  const seen = new Set()
  let startPage
  let endPage
  for (const key of Object.keys(val)) {
    const lower = key.toLowerCase()
    if (seen.has(lower)) return false
    seen.add(lower)
    const v = val[key]
    if (v === undefined) continue
    if (key === "StartPage") {
      if (!Number.isInteger(v) || v < 1 || v > MAX_DOC_PAGE) return false
      startPage = v
    } else if (key === "EndPage") {
      if (!Number.isInteger(v) || v < 1 || v > MAX_DOC_PAGE) return false
      endPage = v
    } else if (key === "ContentLayers") {
      if (!isValidLayers(v, DOC_CONTENT_LAYERS, 2)) return false
    } else if (key === "MediaResolution") {
      if (typeof v !== "string" || !IMAGE_RESOLUTION_VALUES.has(v)) return false
    } else {
      return false
    }
  }
  if (startPage !== undefined && endPage !== undefined && endPage < startPage) return false
  return true
}

function isSafeSpreadsheetOptions(val) {
  if (val === undefined) return true
  if (!isPlainObject(val)) return false
  const seen = new Set()
  for (const key of Object.keys(val)) {
    const lower = key.toLowerCase()
    if (seen.has(lower)) return false
    seen.add(lower)
    const v = val[key]
    if (v === undefined) continue
    if (key === "SheetIndex") {
      if (!Number.isInteger(v) || v < 1 || v > MAX_SHEET_INDEX) return false
    } else if (key === "VisibleCells") {
      if (typeof v !== "string" || !v || v.length > 128 || /[\x00-\x1f\x7f\\/]/.test(v)) return false
    } else if (key === "ContentLayers") {
      if (!isValidLayers(v, SHEET_CONTENT_LAYERS, 3)) return false
    } else if (key === "MediaResolution") {
      if (typeof v !== "string" || !IMAGE_RESOLUTION_VALUES.has(v)) return false
    } else {
      return false
    }
  }
  return true
}

// AudioOptions is the span of a sound to hear: StartTime and EndTime, as
// seconds (12, "12.5", "12.5s") or a clock time ("01:02", "1:02:03.5").
const AUDIO_TIME = /^(?:\d{1,6}(?:\.\d{1,9})?s?|(?:\d{1,3}:)?\d{1,3}:\d{2}(?:\.\d{1,9})?)$/
function isSafeAudioOptions(val) {
  if (val === undefined) return true
  if (!isPlainObject(val)) return false
  for (const [key, v] of Object.entries(val)) {
    if (key !== "StartTime" && key !== "EndTime") return false
    if (v === undefined) continue
    if (typeof v === "number" ? !Number.isFinite(v) || v < 0 || v > 999_999 : typeof v !== "string" || !AUDIO_TIME.test(v)) return false
  }
  return true
}

function isSafeImageOptions(val) {
  if (val === undefined) return true
  if (!val || typeof val !== "object" || Array.isArray(val)) return false
  for (const [k, v] of Object.entries(val)) {
    if (k !== "MediaResolution" && k !== "media_resolution") return false
    if (typeof v !== "string" || !IMAGE_RESOLUTION_VALUES.has(v.toLowerCase())) return false
  }
  return true
}

function decodePathArg(raw) {
  if (typeof raw !== "string" || !raw || /[\0\r\n]/.test(raw)) return ""
  let file = raw
  if (/^file:/i.test(file)) {
    // Accept only file:///... or file://localhost/... with no query, fragment,
    // or percent-encoded dots, slashes, backslashes, nulls, or double-encoding.
    if (!/^file:\/\/(?:localhost)?\/[^?#\r\n]*$/i.test(file)) return ""
    if (/%(?:00|2e|2f|5c|25)/i.test(file)) return ""
    try {
      file = decodeURIComponent(file.replace(/^file:\/\/(?:localhost)?/i, ""))
    } catch {
      return ""
    }
    if (process.platform === "win32" && /^\/[A-Za-z]:[\\/]/.test(file)) {
      file = file.slice(1)
    }
  }
  if (/[\0\r\n]/.test(file)) return ""
  if (process.platform === "win32") {
    file = file.replace(/\//g, "\\")
    if (/^[a-z]:\\/.test(file)) file = file[0].toUpperCase() + file.slice(1)
  }
  return file
}

function isStagedPdfInDir(pdfDir, rawPath) {
  const candidate = decodePathArg(rawPath)
  if (!candidate || !path.isAbsolute(candidate) || strangersPath(candidate)) return false
  let realDir
  try {
    const dirStat = fs.lstatSync(pdfDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return false
    realDir = fs.realpathSync(pdfDir)
  } catch {
    return false
  }
  const normDir = path.resolve(pdfDir)
  let base = ""
  for (const dir of [normDir, realDir]) {
    const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep
    if (candidate.startsWith(prefix)) {
      const rel = candidate.slice(prefix.length)
      if (SAFE_STAGED_NAME.test(rel)) {
        base = rel
        break
      }
    }
  }
  if (!base) return false
  try {
    const expectedRealFile = path.join(realDir, base)
    const fileStat = fs.lstatSync(expectedRealFile)
    if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.nlink !== 1) return false
    return fs.realpathSync(candidate) === expectedRealFile
  } catch {
    return false
  }
}

function pdfReadAllowed(pdfDirs, name, input) {
  if (!pdfDirs.length) return false
  if (name !== "read_file" && name !== "view_file") return false
  const args = input?.toolCall?.args
  if (!isPlainObject(args)) return false

  const paths = []
  const seenLower = new Set()
  let hasDocOpts = false
  let hasSheetOpts = false
  let hasAudioOpts = false
  for (const key of Object.keys(args)) {
    const lower = key.toLowerCase()
    if (seenLower.has(lower)) return false
    seenLower.add(lower)
    const val = args[key]
    if (READ_PATH_KEYS.has(key)) {
      if (typeof val !== "string" || !val) return false
      paths.push(val)
    } else if (READ_META_INT_KEYS.has(key)) {
      if (val !== undefined && !Number.isInteger(val)) return false
    } else if (READ_META_STR_KEYS.has(key)) {
      if (val !== undefined && typeof val !== "string") return false
    } else if (key === "DocumentOptions") {
      if (!isSafeDocumentOptions(val)) return false
      if (val !== undefined) hasDocOpts = true
    } else if (key === "SpreadsheetOptions") {
      if (!isSafeSpreadsheetOptions(val)) return false
      if (val !== undefined) hasSheetOpts = true
    } else if (key === "AudioOptions") {
      if (!isSafeAudioOptions(val)) return false
      if (val !== undefined) hasAudioOpts = true
    } else {
      return false
    }
  }
  if (!paths.length || [hasDocOpts, hasSheetOpts, hasAudioOpts].filter(Boolean).length > 1) return false
  return paths.every((p) => {
    if (!pdfDirs.some((dir) => isStagedPdfInDir(dir, p))) return false
    const ext = path.extname(decodePathArg(p)).slice(1).toLowerCase()
    if (hasDocOpts && !PAGE_DOC_EXTS.has(ext)) return false
    if (hasSheetOpts && !SPREADSHEET_EXTS.has(ext)) return false
    if (hasAudioOpts && !AUDIO_EXTS.has(ext)) return false
    return true
  })
}

function isSafeFileInDir(dir, rawPath) {
  const candidate = decodePathArg(rawPath)
  if (!candidate || !path.isAbsolute(candidate) || strangersPath(candidate)) return false
  let realDir
  try {
    const dirStat = fs.lstatSync(dir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return false
    realDir = fs.realpathSync(dir)
  } catch {
    return false
  }
  let realFile
  try {
    const fileStat = fs.lstatSync(candidate)
    if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.nlink !== 1) return false
    realFile = fs.realpathSync(candidate)
  } catch {
    return false
  }
  const rel = path.relative(realDir, realFile)
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}

function imageToolAllowed(imageDirs, name, input) {
  if (!imageDirs.length) return false
  const args = input?.toolCall?.args
  if (name === "read_file" || name === "view_file") {
    if (!args || typeof args !== "object" || Array.isArray(args)) return false
    const paths = []
    const seenLower = new Set()
    for (const key of Object.keys(args)) {
      const lower = key.toLowerCase()
      if (seenLower.has(lower)) return false
      seenLower.add(lower)
      const val = args[key]
      if (READ_PATH_KEYS.has(key)) {
        if (typeof val !== "string" || !val) return false
        paths.push(val)
      } else if (READ_META_INT_KEYS.has(key)) {
        if (val !== undefined && !Number.isInteger(val)) return false
      } else if (READ_META_STR_KEYS.has(key)) {
        if (val !== undefined && typeof val !== "string") return false
      } else if (key === "ImageOptions" || key === "image_options") {
        if (!isSafeImageOptions(val)) return false
      } else {
        return false
      }
    }
    return paths.length > 0 && paths.every((p) => imageDirs.some((dir) => isSafeFileInDir(dir, p)))
  }
  if (name === "invoke_subagent") {
    if (!args || typeof args !== "object" || Array.isArray(args)) return false
    const subKeySet = new Set(SUBAGENT_NAME_KEYS.map((k) => k.toLowerCase()))
    const targets = []
    const seenLower = new Set()
    for (const key of Object.keys(args)) {
      const lower = key.toLowerCase()
      if (seenLower.has(lower)) return false
      seenLower.add(lower)
      if (subKeySet.has(lower)) {
        const val = args[key]
        if (typeof val !== "string" || !val.trim()) return false
        targets.push(val.trim())
      }
    }
    return targets.length > 0 && targets.every((t) => t.toLowerCase() === "image-generator")
  }
  if (name === "generate_image") {
    if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) return false
    if (!args) return true
    const seenLower = new Set()
    for (const key of Object.keys(args)) {
      const lower = key.toLowerCase()
      if (seenLower.has(lower)) return false
      seenLower.add(lower)
      if (lower !== "imagepaths" && lower !== "image_paths") continue
      const val = args[key]
      if (val === undefined || val === null) continue
      if (!Array.isArray(val)) return false
      for (const p of val) {
        if (typeof p !== "string" || !imageDirs.some((dir) => isSafeFileInDir(dir, p))) return false
      }
    }
    return true
  }
  return false
}

const allowed = []
const pdfDirs = []
const imageDirs = []
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--pdf-dir=")) {
    const dir = arg.slice("--pdf-dir=".length)
    if (dir && path.isAbsolute(dir) && !/[\0\r\n]/.test(dir)) pdfDirs.push(dir)
  } else if (arg.startsWith("--image-dir=")) {
    const dir = arg.slice("--image-dir=".length)
    if (dir && path.isAbsolute(dir) && !/[\0\r\n]/.test(dir)) imageDirs.push(dir)
  } else {
    allowed.push(arg)
  }
}

let name = ""
let input = null
try {
  input = JSON.parse(fs.readFileSync(0, "utf8"))
  if (typeof input?.toolCall?.name === "string") name = input.toolCall.name
} catch {}

const ok = !!name && (
  allowed.some((pattern) => pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern) ||
  pdfReadAllowed(pdfDirs, name, input) ||
  imageToolAllowed(imageDirs, name, input)
)
process.stdout.write(JSON.stringify(ok
  ? { decision: "allow" }
  : { decision: "deny", reason: `${name || "This tool"} is turned off in this session. Use only the tools you were given.` }))
