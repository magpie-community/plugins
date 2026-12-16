// status.mjs — zero-token model health, read from the status.json that the
// ModelLens monitor writes on this computer.
//
// This module never touches the network and never writes. The agent names
// model ids only; the file path comes from the plugin's own user-set options
// (or the default below), so a prompt cannot point it at an arbitrary file.
// The result is a cached monitor snapshot, not a fresh probe: updated_at/age_s
// tell the caller how fresh it is, and `probe` is there when a live check is
// really needed.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const MAX_STATUS_MODELS = 25
export const STATUS_SCHEMA = "modellens/status@1"
export const DEFAULT_STATUS_FILE = "~/.config/magpie/modellens/status.json"

const SUMMARY_KEYS = [
  "advertised", "monitored", "alive", "down", "structural_down",
  "passive_alive", "passive_down", "unknown", "alive_pct",
]
const MODEL_KEYS = [
  "id", "state", "fail", "fail_status", "evidence", "latency_ms",
  "probed_at", "last_ok_at", "next_due_at",
]

function pick(source, keys) {
  const out = {}
  for (const key of keys) {
    if (source && source[key] !== undefined) out[key] = source[key]
  }
  return out
}

export function expandHome(file, home = homedir()) {
  const raw = String(file || "").trim()
  if (!raw) return join(home, ".config", "magpie", "modellens", "status.json")
  if (raw === "~") return home
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return join(home, raw.slice(2))
  return raw
}

export function statusFile(options = {}, home = homedir()) {
  return expandHome(options && options.status_file, home)
}

export function readStatus(args = {}, { options = {}, now = Date.now(), readFile = readFileSync, home = homedir() } = {}) {
  const file = statusFile(options, home)
  let raw
  try {
    raw = readFile(file, "utf8")
  } catch (err) {
    const missing = err && err.code === "ENOENT"
    return {
      available: false,
      status_file: file,
      reason: missing ? "no ModelLens status file yet" : "cannot read the ModelLens status file",
      hint:
        "Have ModelLens write it on this computer: " +
        `modellens-monitor --config <config.json> --data <history.json> --status "${file}" ` +
        "--usage-log ~/.config/magpie/usage.jsonl",
    }
  }
  let status
  try {
    status = JSON.parse(raw)
  } catch {
    return { available: false, status_file: file, reason: "the ModelLens status file is not valid JSON" }
  }
  if (!status || status.schema !== STATUS_SCHEMA || !status.summary || !Array.isArray(status.models)) {
    return { available: false, status_file: file, reason: `not a ${STATUS_SCHEMA} status file` }
  }

  const updated = Date.parse(String(status.updated_at || ""))
  const base = {
    available: true,
    status_file: file,
    gateway: status.gateway || null,
    updated_at: status.updated_at || null,
    age_s: Number.isFinite(updated) ? Math.max(0, Math.round((now - updated) / 1000)) : null,
    summary: pick(status.summary, SUMMARY_KEYS),
    note: "Cached monitor state, not a live probe. Call modellens_probe for a fresh check.",
  }

  const wanted = []
  if (Array.isArray(args.models)) {
    for (const id of args.models) {
      if (typeof id !== "string") continue
      const trimmed = id.trim()
      if (trimmed && !wanted.includes(trimmed)) wanted.push(trimmed)
    }
  }
  if (!wanted.length) {
    return {
      ...base,
      hint: `Pass models=[...] (up to ${MAX_STATUS_MODELS} ids) to look up specific models. No tokens are spent either way.`,
    }
  }

  const byId = new Map()
  for (const model of status.models) {
    if (model && typeof model.id === "string") byId.set(model.id, model)
  }
  const results = wanted.slice(0, MAX_STATUS_MODELS).map((id) => {
    const found = byId.get(id)
    if (!found) {
      return {
        id,
        state: "not_found",
        note: "not in this status file (it may be filtered out or newer than the file; check the model id)",
      }
    }
    return pick(found, MODEL_KEYS)
  })
  return { ...base, models: results }
}
