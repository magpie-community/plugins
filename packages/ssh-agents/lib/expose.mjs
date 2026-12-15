// Auto-expose discovered SSH agents on Magpie's own Agents page, WSL-style.
//
// Magpie lets one plugin package declare one agent (an agent-plugin module
// exported from magpie.agent). For every agent detected on an SSH server this
// module generates a tiny agent-plugin package under
//   <dataDir>/agents/<id>/{package.json, agent.js, mirror.json}
// and registers that folder in Magpie's plugins.json. Magpie edits the local
// mirror.json; the service watches every mirror and writes the chosen model to
// the bound server through SSH (the same merge/backup path as before). Nothing
// is written to the server until the user picks a model in Magpie.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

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

const iconCache = new Map()
export function iconDataUrl(icon) {
  if (iconCache.has(icon)) return iconCache.get(icon)
  let url = ""
  try {
    const svg = fs.readFileSync(path.join(ROOT, "assets", "icons", `${icon}.svg`))
    url = `data:image/svg+xml;base64,${svg.toString("base64")}`
  } catch {}
  iconCache.set(icon, url)
  return url
}

export function exposedStatePath(dataDir) {
  return path.join(dataDir, "exposed.json")
}

export function agentsRoot(dataDir) {
  return path.join(dataDir, "agents")
}

export function instancePaths(dataDir, id) {
  const dir = path.join(agentsRoot(dataDir), id)
  return { dir, mirror: path.join(dir, "mirror.json"), agent: path.join(dir, "agent.js"), pkg: path.join(dir, "package.json") }
}

function atomicWrite(file, text, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`
  fs.writeFileSync(tmp, text, { encoding: "utf8", mode })
  fs.renameSync(tmp, file)
}

function writeIfChanged(file, text, mode = 0o600) {
  try {
    if (fs.readFileSync(file, "utf8") === text) return false
  } catch {}
  atomicWrite(file, text, mode)
  return true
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

// The mirror Magpie's agent plugin writes. desired.connected is true once
// Magpie has connected the agent to one of its models (model + the gateway key
// connect() returned are both present).
export function readInstanceMirror(mirrorPath) {
  let raw = null
  try {
    raw = JSON.parse(fs.readFileSync(mirrorPath, "utf8"))
  } catch {
    return { ok: false, raw: null, desired: { connected: false, model: "" } }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, raw: null, desired: { connected: false, model: "" } }
  }
  let model = String(raw.selectedModel || raw.model || "").trim()
  if (model.startsWith("magpie/")) model = model.slice(7)
  const hasKey = typeof raw.gatewayKey === "string" && raw.gatewayKey.trim() !== ""
  return { ok: true, raw, desired: { connected: !!(model && hasKey), model } }
}

// When Magpie is not connected, keep the mirror's model showing what the
// remote agent actually runs (like WSL agents show their current model).
export function seedMirrorModel(mirrorPath, seedModel) {
  const seed = String(seedModel || "").trim()
  const raw = readJsonFile(mirrorPath, null)
  if (!raw) return false
  const hasKey = typeof raw.gatewayKey === "string" && raw.gatewayKey.trim() !== ""
  if (hasKey) return false
  if (String(raw.model ?? "") === seed) return false
  raw.model = seed
  atomicWrite(mirrorPath, JSON.stringify(raw, null, 2) + "\n", 0o600)
  return true
}

export function assignAgentId(meta, server, agents) {
  const used = new Set(Object.keys(agents || {}))
  if (!used.has(meta.idBase)) return meta.idBase
  let id = `${meta.idBase}-${server.id}`
  let n = 2
  while (used.has(id)) id = `${meta.idBase}-${server.id}-${n++}`
  return id
}

function jsString(s) {
  return JSON.stringify(String(s ?? ""))
}

export function renderAgentJs({ id, displayName, icon, mirror, serverName, agentName }) {
  const mirrorPath = String(mirror).replace(/\\/g, "/")
  const notice = `模型已记录；SSH Agents 插件会把配置同步到「${serverName}」上的 ${agentName}，重启远端 ${agentName} 后生效。`
  return `// Generated by magpie-ssh-agents — do not edit.
// Exposes an agent on an SSH server as an independent Magpie agent.
// Magpie edits the local mirror file; the plugin syncs it to the server over SSH.

export const agent = {
  id: ${jsString(id)},
  name: ${jsString(displayName)},
  icon: ${jsString(icon)},
  config: ${jsString(mirrorPath)},
  model: "model",
  notice: ${jsString(notice)},
}

export function connect({ gateway, model }) {
  return {
    selectedModel: model && model.id,
    gatewayUrl: gateway && gateway.url,
    gatewayV1: gateway && gateway.v1,
    gatewayKey: gateway && gateway.key,
  }
}
`
}

export function renderPackageJson({ id, displayName, serverName, agentName }) {
  return (
    JSON.stringify(
      {
        name: `magpie-ssh-agent-${String(id).toLowerCase()}`,
        version: "0.1.0",
        private: true,
        description: `SSH Agents: ${agentName} on ${serverName}`,
        type: "module",
        magpie: {
          name: displayName,
          agent: "./agent.js",
        },
      },
      null,
      2
    ) + "\n"
  )
}

// ensureInstanceFiles creates/updates the generated package for one exposed
// agent and returns whether anything changed. An existing mirror is kept; a
// new mirror starts with the remote agent's current model as its value.
export function ensureInstanceFiles({ dataDir, entry, meta, server, displayName, seedModel }) {
  const paths = instancePaths(dataDir, entry.id)
  fs.mkdirSync(paths.dir, { recursive: true })
  let changed = false
  if (!fs.existsSync(paths.mirror)) {
    atomicWrite(paths.mirror, JSON.stringify({ model: String(seedModel || "") }, null, 2) + "\n", 0o600)
    changed = true
  }
  const icon = iconDataUrl(meta.icon)
  const agentSource = renderAgentJs({
    id: entry.id,
    displayName,
    icon,
    mirror: paths.mirror,
    serverName: server.name,
    agentName: meta.name,
  })
  if (writeIfChanged(paths.agent, agentSource, 0o644)) changed = true
  const pkgSource = renderPackageJson({ id: entry.id, displayName, serverName: server.name, agentName: meta.name })
  if (writeIfChanged(paths.pkg, pkgSource, 0o644)) changed = true
  return changed
}

function normKey(p) {
  const s = path.normalize(path.resolve(String(p || ""))).replace(/[\\/]+$/, "")
  return process.platform === "win32" ? s.toLowerCase() : s
}

// registerExposedPlugins makes sure plugins.json lists every generated agent
// package folder and no stale one. Magpie reads plugins.json live for the
// Agents page and the CLI, so no plugin-host restart is needed.
export function registerExposedPlugins(configDirPath, rootDir, dirs) {
  const file = path.join(configDirPath, "plugins.json")
  let doc = readJsonFile(file, { plugins: [] })
  if (!Array.isArray(doc.plugins)) doc = { ...doc, plugins: [] }
  const rootKey = normKey(rootDir)
  const isOurs = (spec) => {
    if (typeof spec !== "string" || /^(npm:|github:|git\+|https?:)/i.test(spec)) return false
    const k = normKey(spec)
    return k === rootKey || k.startsWith(rootKey + path.sep)
  }
  const desired = (dirs || []).map((d) => path.resolve(d))
  const desiredKeys = new Set(desired.map(normKey))
  const nonOurs = doc.plugins.filter((e) => !isOurs(e && e.spec))
  const kept = doc.plugins.filter((e) => isOurs(e && e.spec) && desiredKeys.has(normKey(e.spec)))
  const have = new Set(kept.map((e) => normKey(e.spec)))
  const additions = desired.filter((d) => !have.has(normKey(d))).map((d) => ({ spec: d }))
  const next = [...nonOurs, ...kept, ...additions]
  const before = JSON.stringify(doc.plugins)
  const after = JSON.stringify(next)
  if (before === after) return false
  const nextDoc = { ...doc, plugins: next }
  try {
    atomicWrite(file, JSON.stringify(nextDoc, null, 2) + "\n", 0o644)
    return true
  } catch {
    return false
  }
}

// Remove the bridge files from the earlier single-agent version.
export function cleanupLegacy(dataDir) {
  for (const rel of ["agents/codex-ssh.json", "bridge.json", "bridge-state.json"]) {
    try {
      fs.rmSync(path.join(dataDir, rel), { force: true })
    } catch {}
  }
}

export function removeInstanceDir(dataDir, id) {
  try {
    fs.rmSync(instancePaths(dataDir, id).dir, { recursive: true, force: true })
  } catch {}
}

