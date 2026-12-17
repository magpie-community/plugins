// Auto-discovers agents on SSH servers and tracks their per-server state.
//
// Unlike the earlier generated-agent approach, this module does NOT create
// Magpie agent plugin packages or touch Magpie's plugin registry. The page
// plugin owns the entire experience: discovered agents are stored in
// exposed.json, and the page lets the user choose a model, adjust settings
// and connect/disconnect each agent directly.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export const EXPOSE_KINDS = [
  { kind: "claude", idBase: "claude-ssh", name: "Claude Code", icon: "claude" },
  { kind: "codex", idBase: "codex-ssh", name: "Codex", icon: "codex" },
  { kind: "opencode", idBase: "opencode-ssh", name: "OpenCode", icon: "opencode" },
  { kind: "grok", idBase: "grok-ssh", name: "Grok Build", icon: "grok" },
  { kind: "dsh", idBase: "dsh-ssh", name: "DeepSeek Harness", icon: "dsh" },
]

export function exposeKind(kind) {
  return EXPOSE_KINDS.find((k) => k.kind === kind) || null
}

export function exposedStatePath(dataDir) {
  return path.join(dataDir, "exposed.json")
}

function atomicWrite(file, text, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`
  fs.writeFileSync(tmp, text, { encoding: "utf8", mode })
  fs.renameSync(tmp, file)
}

export function readJsonFile(file, fallback) {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"))
    if (v && typeof v === "object" && !Array.isArray(v)) return v
  } catch {}
  return fallback
}

export function readExposedState(dataDir) {
  const raw = readJsonFile(exposedStatePath(dataDir), {})
  const agents = raw.agents && typeof raw.agents === "object" && !Array.isArray(raw.agents) ? raw.agents : {}
  return { version: 1, agents }
}

export function writeExposedState(dataDir, state) {
  atomicWrite(exposedStatePath(dataDir), JSON.stringify({ version: 1, agents: state.agents || {} }, null, 2) + "\n", 0o600)
}

export function normalizeDesired(input, seedModel = "") {
  const d = input && typeof input === "object" && !Array.isArray(input) ? input : {}
  const rawModel = typeof d.model === "string" ? d.model.trim() : ""
  const model = rawModel || String(seedModel || "").trim()
  let allowedModels = null
  if (Array.isArray(d.allowedModels)) {
    const ids = []
    for (const item of d.allowedModels) {
      const id = typeof item === "string" ? item.trim() : typeof item?.id === "string" ? item.id.trim() : ""
      if (id && !ids.includes(id)) ids.push(id)
    }
    allowedModels = ids.length ? ids : null
  }
  const settings =
    d.settings && typeof d.settings === "object" && !Array.isArray(d.settings) ? { ...d.settings } : {}
  return { connected: !!d.connected, model, allowedModels, settings }
}

export function assignAgentId(meta, server, agents) {
  const used = new Set(Object.keys(agents || {}))
  if (!used.has(meta.idBase)) return meta.idBase
  let id = `${meta.idBase}-${server.id}`
  let n = 2
  while (used.has(id)) id = `${meta.idBase}-${server.id}-${n++}`
  return id
}
