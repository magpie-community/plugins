// agy's PreToolUse hook for a session on agy's default agent (default-agent.mjs).
// agy runs it before every tool call with the call as JSON on stdin; the
// arguments are the tool names the session may call, a trailing * matching a
// prefix. In a native web search session (`search_web` allowed alongside
// `mcp_ide-tools_*`), `read_file` / `view_file` is additionally allowed only on
// this session's own regular spilled step output file
// (`<agyDir>/brain/<conversationId>/.system_generated/steps/<step>/output.txt`).
// Any other call is denied, and agy fails it without running it.
import fs from "node:fs"
import path from "node:path"

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
const SAFE_STEP = /^[A-Za-z0-9_-]{1,64}$/
const READ_PATH_KEYS = new Set(["Path", "AbsolutePath", "FilePath", "TargetFile", "path", "file_path", "file"])
const READ_META_INT_KEYS = new Set(["StartLine", "EndLine", "ByteOffset"])
const READ_META_STR_KEYS = new Set(["toolSummary"])

function decodeSpilledPathArg(raw) {
  if (typeof raw !== "string" || !raw || /[\0\r\n]/.test(raw)) return ""
  let file = raw
  if (/^file:/i.test(file)) {
    // Accept only `file:///...` or `file://localhost/...` with no query (`?`),
    // no fragment (`#`), and no percent-encoded dots, slashes, backslashes,
    // nulls, or double-encoding (`%25`). Never use `new URL().pathname`, which
    // silently collapses `..` segments and ignores arbitrary hostnames.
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

function matchLiteralStepPrefix(candidate, baseAgyDir, convId) {
  const prefix = path.join(baseAgyDir, "brain", convId, ".system_generated", "steps") + path.sep
  const suffix = path.sep + "output.txt"
  if (!candidate.startsWith(prefix) || !candidate.endsWith(suffix)) return ""
  if (candidate.length <= prefix.length + suffix.length) return ""
  const step = candidate.slice(prefix.length, candidate.length - suffix.length)
  return SAFE_STEP.test(step) ? step : ""
}

function isSessionSpilledFile(agyDir, convId, rawPath) {
  const candidate = decodeSpilledPathArg(rawPath)
  if (!candidate || !path.isAbsolute(candidate)) return false
  let realAgy
  try {
    realAgy = fs.realpathSync(agyDir)
  } catch {
    return false
  }
  const normAgy = path.resolve(agyDir)
  const step = matchLiteralStepPrefix(candidate, normAgy, convId) ||
    matchLiteralStepPrefix(candidate, realAgy, convId)
  if (!step) return false

  try {
    let cur = realAgy
    for (const seg of ["brain", convId, ".system_generated", "steps", step]) {
      cur = path.join(cur, seg)
      const st = fs.lstatSync(cur)
      if (st.isSymbolicLink() || !st.isDirectory()) return false
    }
    const expectedRealFile = path.join(cur, "output.txt")
    const fileStat = fs.lstatSync(expectedRealFile)
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return false
    return fs.realpathSync(candidate) === expectedRealFile
  } catch {
    return false
  }
}

function spilledReadAllowed(allowed, name, input) {
  if (name !== "read_file" && name !== "view_file") return false
  if (!allowed.includes("search_web") || !allowed.includes("mcp_ide-tools_*")) return false
  const convId = input?.conversationId
  if (typeof convId !== "string" || !SAFE_ID.test(convId)) return false
  const home = process.env.HOME || process.env.USERPROFILE || ""
  const agyDir = process.env.AGY_BRIDGE_AGY_DIR || (home ? path.join(home, ".gemini", "antigravity-cli") : "")
  if (!agyDir || !path.isAbsolute(agyDir)) return false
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
  return paths.every((p) => isSessionSpilledFile(agyDir, convId, p))
}

const allowed = process.argv.slice(2)
let name = ""
let input = null
try {
  input = JSON.parse(fs.readFileSync(0, "utf8"))
  if (typeof input?.toolCall?.name === "string") name = input.toolCall.name
} catch {}
const ok = !!name && (
  allowed.some((pattern) => pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern) ||
  spilledReadAllowed(allowed, name, input)
)
process.stdout.write(JSON.stringify(ok
  ? { decision: "allow" }
  : { decision: "deny", reason: `${name || "This tool"} is turned off in this session. Use only the tools you were given.` }))
