// agy's PreToolUse hook for a session on agy's default agent (default-agent.mjs).
// Shares its strict path-decoding and argument-key validation model with
// packages/agy-cli/tool-gate.mjs (spilledReadAllowed), adapted here for
// staged PDF attachments: when --pdf-dir=<dir> is passed, read_file / view_file
// is allowed ONLY for regular, non-symlink, single-link (<64-hex-sha256>.pdf)
// files directly inside that directory. Any other call is denied.
import fs from "node:fs"
import path from "node:path"

const SAFE_PDF_NAME = /^[0-9a-f]{64}\.pdf$/
const READ_PATH_KEYS = new Set(["Path", "AbsolutePath", "FilePath", "TargetFile", "path", "file_path", "file"])
const READ_META_INT_KEYS = new Set(["StartLine", "EndLine", "ByteOffset"])
const READ_META_STR_KEYS = new Set(["toolSummary"])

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
  if (!candidate || !path.isAbsolute(candidate)) return false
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
      if (SAFE_PDF_NAME.test(rel)) {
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
    } else {
      return false
    }
  }
  if (!paths.length) return false
  return paths.every((p) => pdfDirs.some((dir) => isStagedPdfInDir(dir, p)))
}

const allowed = []
const pdfDirs = []
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--pdf-dir=")) {
    const dir = arg.slice("--pdf-dir=".length)
    if (dir && path.isAbsolute(dir) && !/[\0\r\n]/.test(dir)) pdfDirs.push(dir)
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
  pdfReadAllowed(pdfDirs, name, input)
)
process.stdout.write(JSON.stringify(ok
  ? { decision: "allow" }
  : { decision: "deny", reason: `${name || "This tool"} is turned off in this session. Use only the tools you were given.` }))
