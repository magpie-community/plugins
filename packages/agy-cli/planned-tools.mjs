// agy can write a whole planner response before it asks MCP for the first
// call. Only consider tools the client declared for this turn.
import fs from "node:fs"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { restoreSlashCommands } from "./cloak.mjs"

const MAX_BYTES = 256 * 1024
const MAX_CALLS = 16

// Read a bounded suffix of this session only. Never look past a broken
// record or a more recent planner to find a plan that happens to match.
function latest(file) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) return null
    const size = Math.min(stat.size, MAX_BYTES)
    const buf = Buffer.alloc(size)
    if (fs.readSync(fd, buf, 0, size, stat.size - size) !== size) return null
    const lines = buf.toString("utf8").trimEnd().split("\n")
    if (size < stat.size) lines.shift()
    for (const line of lines.reverse()) {
      if (!line) continue
      if (line.includes("\uFFFD")) return null
      const row = JSON.parse(line)
      if (!Number.isSafeInteger(row?.step_index)) return null
      if (row.type === "PLANNER_RESPONSE" || row.type === "USER_INPUT") return row
      if (row.type !== "GENERIC") return null
    }
    return size < stat.size ? null : { step_index: -1 }
  } catch (error) {
    return error.code === "ENOENT" ? { step_index: -1 } : null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

// Some agy transcripts omit response_id. The cursor is scoped to one
// session. Use both fields: steps can share a second, and a rewritten
// step can keep its index. Callback matching also checks the full plan.
function plannerKey(row) {
  const id = row.response_id
  if (id != null && id !== "") return typeof id === "string" && id.trim() ? "id:" + id : null
  const time = row.created_at
  if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(time) || !Number.isFinite(Date.parse(time))) return null
  return `step:${row.step_index}:${time}`
}

// Remember what predated session/prompt, including on a resumed session.
export function toolPlanCursor(proc) {
  if (!proc.agyDir || typeof proc.sessionId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(proc.sessionId)) return null
  const file = path.join(proc.agyDir, "brain", proc.sessionId, ".system_generated", "logs", "transcript_full.jsonl")
  const row = latest(file)
  return row && { file, step: row.step_index, key: plannerKey(row) }
}

// agy can keep a descriptive toolSummary in the transcript but strip it
// from MCP. Ignore only a top-level summary the bridge had to supply.
function withoutSummary(args) {
  if (typeof args.toolSummary !== "string") return args
  const { toolSummary, ...rest } = args
  return rest
}

export function matchesPlannedTool(call, name, args, ignoreSummary) {
  if (call.name !== name) return false
  return ignoreSummary
    ? isDeepStrictEqual(withoutSummary(call.arguments), withoutSummary(args))
    : isDeepStrictEqual(call.arguments, args)
}

// If a skipped generation isn't on disk yet, the next row may belong
// to it. Consume that row without pre-sending any of its calls.
export function skipToolPlan(cursor) {
  const row = latest(cursor.file)
  if (!row || row.step_index <= cursor.step) {
    cursor.skipNext = true
    return
  }
  cursor.step = row.step_index
  cursor.key = plannerKey(row) ?? cursor.key
  cursor.skipNext = false
}

export function plannedTools(cursor, proc, emitted, prefix, clientToolInput) {
  const row = latest(cursor.file)
  if (!row || row.step_index <= cursor.step) return []
  cursor.step = row.step_index
  const key = plannerKey(row)
  if (!key || key === cursor.key) return []
  cursor.key = key
  if (cursor.skipNext) {
    cursor.skipNext = false
    return []
  }
  const calls = row.tool_calls
  if (row.type !== "PLANNER_RESPONSE" || row.status !== "DONE" ||
    !Array.isArray(calls) || calls.length <= emitted.length || calls.length > MAX_CALLS) return []

  const plan = []
  for (const entry of calls) {
    if (typeof entry?.name !== "string" || !entry.name.startsWith(prefix)) return []
    // Resolve a shortened MCP name before checking the client's catalog.
    const name = proc.clientToolName(entry.name.slice(prefix.length))
    if (proc.hostedTools?.has(name)) return []
    const tool = proc.tools.find(t => t.name === name)
    const args = entry.args
    if (!tool || !args || typeof args !== "object" || Array.isArray(args) ||
      args.waitForPreviousTools || args.wait_for_previous_tools || entry.waitForPreviousTools || entry.wait_for_previous_tools) return []
    // agy consumes its own toolSummary before invoking MCP. Never expose
    // the bridge's local spilled-output paths or guess at duplicate calls.
    const { toolSummary, ...rest } = args
    if (JSON.stringify(rest).includes(".system_generated")) return []
    const raw = tool.inputSchema?.properties?.toolSummary ? args : rest
    const input = clientToolInput(tool, restoreSlashCommands(raw, proc.slashCommands))
    // Two calls differing only in their summaries can be indistinguishable
    // on MCP. Never issue either of them early.
    if (plan.some(c => matchesPlannedTool(c, name, input, true))) return []
    plan.push({ name, arguments: input })
  }
  // agy can send several real calls together, then wait for their results
  // before sending the rest. Verify the entire prefix in order.
  if (!emitted.every((c, i) => matchesPlannedTool(plan[i], c.name, c.arguments, c.restoredSummary))) return []
  cursor.calls = calls
  return plan.slice(emitted.length)
}

// Only a confirmed new generation can legitimately repeat an action.
// A missing or truncated transcript must never trigger a second execution.
export function plannerState(cursor) {
  const row = latest(cursor.file)
  if (row?.type !== "PLANNER_RESPONSE") return "unknown"
  const key = plannerKey(row)
  if (!key) return "unknown"
  // A newer generation owns its real callbacks even while its full plan
  // is being written. Only completed plans can supply additional calls.
  if (row.step_index > cursor.step && key !== cursor.key) return "next"
  if (row.status !== "DONE") return "unknown"
  if (row.step_index === cursor.step && key === cursor.key && isDeepStrictEqual(row.tool_calls, cursor.calls)) return "same"
  return "unknown"
}
