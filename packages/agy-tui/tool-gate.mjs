// A copy of packages/agy-cli/tool-gate.mjs: a change to one goes to the other.
// agy's PreToolUse hook for a session on agy's default agent (default-agent.mjs).
// agy runs it before every tool call with the call as JSON on stdin; any
// argument with a trailing * matches a tool-name prefix, and an argument
// "read_file=<path>" allows read_file only when its Path is that exact
// absolute file. Any other call is denied, and agy fails it without running it.
// Nothing but node:fs and node:path: it runs twice for every call.
import fs from "node:fs"
import path from "node:path"

const allowed = process.argv.slice(2)
let name = ""
let callArgs = null
try {
  const input = JSON.parse(fs.readFileSync(0, "utf8"))
  if (typeof input?.toolCall?.name === "string") name = input.toolCall.name
  if (input?.toolCall?.args && typeof input.toolCall.args === "object" && !Array.isArray(input.toolCall.args)) {
    callArgs = input.toolCall.args
  }
} catch {}

const absolutePath = (value) => process.platform === "win32"
  ? /^[A-Za-z]:[\\/]/.test(value)
  : path.isAbsolute(value)

const comparisonPath = (value) => {
  if (typeof value !== "string" || !value || /[\0\r\n]/.test(value)) return ""
  if (/^[\\/]{2}/.test(value)) return ""
  if (value.split(/[\\/]+/).includes("..")) return ""
  if (/[\\/]$/.test(value)) return ""
  if (!absolutePath(value)) return ""
  return path.resolve(value)
}

const samePath = (left, right) => process.platform === "win32"
  ? left.toLowerCase() === right.toLowerCase()
  : left === right

const readAllowed = name === "read_file"
  ? comparisonPath(callArgs?.Path)
  : ""

const ok = !!name && allowed.some((pattern) => {
  if (pattern.startsWith("read_file=")) {
    const file = comparisonPath(pattern.slice("read_file=".length))
    return !!readAllowed && !!file && samePath(readAllowed, file)
  }
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern
})

process.stdout.write(JSON.stringify(ok
  ? { decision: "allow" }
  : { decision: "deny", reason: `${name || "This tool"} is turned off in this session. Use only the tools you were given.` }))
