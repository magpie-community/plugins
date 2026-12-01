import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"

export function projectUsageRow(row) {
  return {
    t: row.t,
    provider: row.provider,
    providerAccount: row.providerAccount,
    model: row.model,
    served: row.served,
    upstream: row.upstream,
    session: row.session,
    native_session: row.native_session,
    subagent: row.subagent,
    parent_agent: row.parent_agent,
    in: row.in,
    cache_read: row.cache_read,
    cache_write: row.cache_write,
    cache_write_1h: row.cache_write_1h,
    cache_unknown: row.cache_unknown,
    status: row.status,
    kind: row.kind,
    source: row.source,
    compaction: row.compaction,
  }
}

export async function readUsageFile(file, options = {}) {
  const project = options.project || projectUsageRow
  const since = Number.isFinite(options.since) ? options.since : -Infinity
  const now = Number.isFinite(options.now) ? options.now : Infinity
  const keep = (row) => {
    const time = Date.parse(row.t)
    return Number.isFinite(time) && time >= since && time <= now
  }
  const rows = []
  let parseErrors = 0
  let exists = true
  try {
    await stat(file)
  } catch (error) {
    if (error?.code === "ENOENT") return { rows, parseErrors, exists: false, error: null }
    return { rows, parseErrors, exists: false, error }
  }
  try {
    const stream = createReadStream(file, { encoding: "utf8" })
    let buffer = ""
    for await (const chunk of stream) {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        try {
          const row = JSON.parse(line)
          if (row && typeof row === "object" && !Array.isArray(row)) {
            if (keep(row)) rows.push(project(row))
          } else parseErrors++
        } catch {
          parseErrors++
        }
      }
    }
    if (buffer.trim()) {
      try {
        const row = JSON.parse(buffer.trim())
        if (row && typeof row === "object" && !Array.isArray(row)) {
          if (keep(row)) rows.push(project(row))
        } else parseErrors++
      } catch {
        parseErrors++
      }
    }
  } catch (error) {
    return { rows, parseErrors, exists, error }
  }
  return { rows, parseErrors, exists, error: null }
}
