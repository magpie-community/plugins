import { createInterface } from "node:readline"
import { TIMING_PREFIX } from "../lib/timing.mjs"

const kinds = ["spawn", "reuse", "tool"]
const stages = ["cli", "account", "catalogAndBody", "prepare", "queue", "worker", "initialize", "mcp", "session", "standby", "configure", "tools", "firstEvent"]
const validMs = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
const sampleSize = 1024

function distribution(samples) {
  samples.sort((a, b) => a - b)
  const count = samples.length
  const percentile = fraction => samples[Math.ceil(count * fraction) - 1] ?? null
  return { count, p50: percentile(0.5), p95: percentile(0.95) }
}

// Use only a bounded sample of numeric fields from local host logs.
// Never copy input lines or user-supplied labels into the report.
export async function summarizeTimings(input) {
  const rows = []
  let observed = 0
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    const start = line.indexOf(TIMING_PREFIX)
    if (start < 0 || line.length - start > 4096) continue
    let row
    try { row = JSON.parse(line.slice(start + TIMING_PREFIX.length)) } catch { continue }
    if (!kinds.includes(row?.kind) || !validMs(row.ms?.total)) continue
    const ms = { total: row.ms.total }
    for (const name of stages) if (validMs(row.ms[name])) ms[name] = row.ms[name]
    rows[observed++ % sampleSize] = { kind: row.kind, ms }
  }
  const byKind = {}
  for (const kind of kinds) byKind[kind] = distribution(rows.filter(r => r.kind === kind).map(r => r.ms.total))
  const starts = byKind.spawn.count + byKind.reuse.count
  const stagesMs = {}
  for (const stage of stages) {
    const values = rows.map(r => r.ms[stage]).filter(validMs)
    if (values.length) stagesMs[stage] = distribution(values)
  }
  return {
    observed, sampled: rows.length,
    reusePercent: starts ? Math.round(1000 * byKind.reuse.count / starts) / 10 : null,
    timeToFirstEventMs: byKind, stagesMs,
  }
}
