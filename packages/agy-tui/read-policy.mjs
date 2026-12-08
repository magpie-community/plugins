import path from "node:path"
import { Refusal } from "./refusal.mjs"
import { MCP_SERVER } from "./tool-names.mjs"

const MCP_FUNCTIONS = `mcp_${MCP_SERVER}_*`
const MCP_ALLOW = `mcp(${MCP_SERVER}/*)`
const AGY_DENIED = ["read_file(*)", "write_file(*)", "command(*)", "execute_url(*)"]

const SCRIPT_UNSAFE = /["\x00-\x1f\x7f\uD800-\uDFFF]/u
const WINDOWS_COMMAND_UNSAFE = /[%!&<>()@^|;,=]/

const policyRefusal = (message) => new Refusal(500, `agy-tui couldn't build the turn's read policy: ${message}`)

const absolutePath = (value) => process.platform === "win32"
  ? /^[A-Za-z]:[\\/]/.test(value)
  : path.isAbsolute(value)

function checkPlainPath(value, label, { command = false } = {}) {
  if (typeof value !== "string") throw policyRefusal(`${label} is not a string`)
  if (SCRIPT_UNSAFE.test(value)) {
    throw policyRefusal(`${label} has a quote, a control character or an isolated surrogate`)
  }
  if (/^[\\/]{2}/.test(value)) throw policyRefusal(`${label} is a UNC path`)
  if (value.split(/[\\/]+/).includes("..")) throw policyRefusal(`${label} has a .. segment`)
  if (!absolutePath(value)) throw policyRefusal(`${label} is not an absolute path`)
  if (command && process.platform === "win32" && WINDOWS_COMMAND_UNSAFE.test(value)) {
    throw policyRefusal(`${label} has a character the Windows hook wrapper cannot carry`)
  }
}

function attachmentFiles(ws, readable) {
  checkPlainPath(ws, "the workspace", { command: true })
  if (!Array.isArray(readable)) throw policyRefusal("readable is not a list of files")

  const root = path.resolve(ws, "attachments")
  return readable.map((value) => {
    checkPlainPath(value, "an attachment path")
    if (/[\\/. ]$/.test(value)) {
      throw policyRefusal("an attachment path ends in a separator, a dot or a space")
    }
    const file = path.resolve(value)
    const relative = path.relative(root, file)
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw policyRefusal("an attachment path is outside the turn's attachments folder")
    }
    return file
  })
}

// turnPolicy applies the four-cell read policy: no PDF keeps the current
// settings and hook list exactly; a PDF turn removes the read_file blanket
// denial, adds a private-mode second line of defence, and names each readable
// file exactly in both the settings and the hook. readable are absolute files
// that stageAssets wrote under ws/attachments.
export function turnPolicy(options = {}) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw policyRefusal("the turn options are not an object")
  }
  const { ws, readable = [], withTools = false } = options
  const files = attachmentFiles(ws, readable)
  const pdfMode = files.length > 0
  if (!pdfMode) {
    return {
      settings: {
        trustedWorkspaces: [ws],
        permissions: { ...(withTools ? { allow: [MCP_ALLOW] } : {}), deny: AGY_DENIED },
      },
      hookAllowed: withTools ? [MCP_FUNCTIONS] : [],
      instructions: "",
      pdfMode: false,
    }
  }

  const allow = [...(withTools ? [MCP_ALLOW] : []), ...files.map((file) => `read_file(${file})`)]
  const instructions = [
    "The user attached PDF files that may be read in this turn.",
    "Use agy's read_file tool with Path set exactly to one of these absolute paths:",
    ...files.map((file) => `- ${file}`),
    "No other agy tool is permitted in this turn.",
  ].join("\n")

  return {
    settings: {
      trustedWorkspaces: [ws],
      agentMode: "",
      permissions: { allow, deny: AGY_DENIED.slice(1) },
    },
    hookAllowed: [...(withTools ? [MCP_FUNCTIONS] : []), ...files.map((file) => `read_file=${file}`)],
    instructions,
    pdfMode: true,
  }
}
