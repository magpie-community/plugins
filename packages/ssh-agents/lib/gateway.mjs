// Everything that talks to the desktop Magpie this plugin runs under:
// its config folder (settings.json, gateway.json), its model catalog and the
// native `agent config` generator (POST /v1/magpie/agent-config).

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export function configDir() {
  const xdg = String(process.env.XDG_CONFIG_HOME || "").trim()
  return xdg ? path.join(xdg, "magpie") : path.join(os.homedir(), ".config", "magpie")
}

export function dataDir() {
  const override = String(process.env.MAGPIE_SSH_AGENTS_DATA || "").trim()
  return override ? path.resolve(override) : path.join(configDir(), "ssh-agents")
}

export function readDesktopSettings() {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(configDir(), "settings.json"), "utf8"))
    if (doc && typeof doc === "object") return doc
  } catch {}
  return {}
}

export function localGatewayPort() {
  const envAddr = String(process.env.MAGPIE_ADDR || "").trim()
  const fromAddr = (s) => {
    const t = String(s || "").trim()
    const m = /:(\d{1,5})$/.exec(t)
    if (!m) return 0
    const n = Number(m[1])
    return n > 0 && n < 65536 ? n : 0
  }
  try {
    const gw = JSON.parse(fs.readFileSync(path.join(configDir(), "gateway.json"), "utf8"))
    const p = fromAddr(gw?.addr)
    if (p) return p
  } catch {}
  const p = fromAddr(envAddr)
  return p || 3425
}

export function localGatewayBase() {
  const explicit = String(process.env.MAGPIE_SSH_AGENTS_GATEWAY || "").trim()
  if (explicit) return explicit.replace(/\/+$/, "")
  return `http://127.0.0.1:${localGatewayPort()}`
}

// The key this plugin writes to remote agents is always a key the user chose
// and can revoke. Magpie's LAN sharing key is deliberately not a fallback: it
// is the master key for every LAN client, and this plugin copies it to every
// configured server.
export function gatewayKey(options = {}) {
  const fromOptions = String(options?.gatewayKey || "").trim()
  if (fromOptions) return { key: fromOptions, source: "options" }
  return { key: "", source: "none" }
}

function ipWeight(ip) {
  if (/^10\./.test(ip)) return 1
  if (/^192\.168\./.test(ip)) return 2
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 3
  return 5
}

// lanAddresses lists this computer's non-internal IPv4 addresses, best guess
// first (real LAN adapters before virtual ones such as WSL's or Hyper-V's).
export function lanAddresses() {
  const ifaces = os.networkInterfaces()
  const found = []
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const info of list || []) {
      if (info.family !== "IPv4" || info.internal) continue
      const ip = info.address
      if (ip.startsWith("169.254.")) continue
      const virtual = /vEthernet|WSL|Hyper-V|docker|br-|vmnet|virtualbox|loopback/i.test(name)
      found.push({ ip, weight: (virtual ? 20 : 0) + ipWeight(ip) })
    }
  }
  found.sort((a, b) => a.weight - b.weight)
  return [...new Set(found.map((f) => f.ip))]
}

// candidateGatewayUrls lists the addresses a remote server might use to reach
// this computer's Magpie gateway: an explicit override first, then every
// non-internal IPv4 address on this computer, best guess first. The server
// probe tests them in order with curl and keeps whichever answers 200.
export function candidateGatewayUrls(options = {}, server = null, settings = readDesktopSettings()) {
  const port = localGatewayPort()
  const urls = []
  const add = (u) => {
    const s = String(u || "").trim().replace(/\/+$/, "")
    if (s && !urls.includes(s)) urls.push(s)
  }
  add(server?.gatewayUrl)
  add(options?.gatewayUrl)
  for (const ip of lanAddresses()) add(`http://${ip}:${port}`)
  return urls
}


export function originOf(url) {
  try {
    const u = new URL(String(url || "").trim())
    const scheme = u.protocol.toLowerCase()
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "")
    const port = u.port || (scheme === "https:" ? "443" : scheme === "http:" ? "80" : "")
    return `${scheme}//${host}:${port}`
  } catch {
    return ""
  }
}

export function sameOrigin(a, b) {
  const oa = originOf(a)
  return !!oa && oa === originOf(b)
}

function normalizeModel(m) {
  const id = String(m?.id || "").trim()
  if (!id) return null
  let levels = []
  if (Array.isArray(m?.reasoning_levels)) levels = m.reasoning_levels.filter((x) => typeof x === "string")
  else if (Array.isArray(m?.supported_reasoning_levels)) {
    levels = m.supported_reasoning_levels.map((x) => (typeof x === "string" ? x : x?.effort)).filter((x) => typeof x === "string")
  }
  return {
    id,
    label: String(m.magpie_label || m.display_name || id),
    name: String(m.display_name || id),
    provider: String(m.owned_by || id.split("/")[0] || ""),
    context: Number(m.context_window || m.context_length || 0) || 0,
    maxOutput: Number(m.max_output_tokens || 0) || 0,
    reasoning: !!m.reasoning,
    reasoningLevels: levels,
    nativeEndpoints: Array.isArray(m.native_endpoints) ? m.native_endpoints.filter((x) => typeof x === "string") : [],
    type: String(m.type || "model"),
  }
}

let modelCache = { at: 0, models: [], error: "" }

export async function listModels({ maxAgeMs = 15000, force = false } = {}) {
  const now = Date.now()
  if (!force && modelCache.models.length && now - modelCache.at < maxAgeMs) return modelCache
  try {
    const res = await fetch(`${localGatewayBase()}/v1/models`, { signal: AbortSignal.timeout(6000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const doc = await res.json()
    const models = (Array.isArray(doc?.data) ? doc.data : []).map(normalizeModel).filter(Boolean)
    modelCache = { at: now, models, error: "" }
  } catch (e) {
    modelCache = { at: now, models: modelCache.models, error: `读取本机 Magpie 模型列表失败：${e?.message || e}` }
  }
  return modelCache
}

const agentModelCache = new Map()

// The model list Magpie shows a specific agent id (a built-in kind such as
// codex, claude, opencode...): GET /agent/<id>/v1/models narrows the catalog
// by that agent's visibility and picked models. It needs the active gateway
// key because the gateway resolves the key/agent visibility.
export async function listAgentModels(agentId, key, { maxAgeMs = 15000, force = false } = {}) {
  const id = String(agentId || "").trim()
  const now = Date.now()
  const cached = agentModelCache.get(id)
  if (!force && cached && !cached.error && now - cached.at < maxAgeMs) return cached
  try {
    const headers = {}
    if (key) headers.authorization = `Bearer ${key}`
    const res = await fetch(`${localGatewayBase()}/agent/${encodeURIComponent(id)}/v1/models`, {
      headers,
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const doc = await res.json()
    const models = (Array.isArray(doc?.data) ? doc.data : []).map(normalizeModel).filter(Boolean)
    const entry = { at: now, models, error: "" }
    agentModelCache.set(id, entry)
    return entry
  } catch (e) {
    const entry = {
      at: now,
      models: cached?.models || [],
      error: `读取 ${id} 的模型列表失败：${e?.message || e}`,
    }
    agentModelCache.set(id, entry)
    return entry
  }
}

export async function requestAgentConfig({ agent, gateway, key, model, authKey, models }) {
  const body = { agent, gateway, key, model }
  if (Array.isArray(models) && models.length > 0) {
    body.models = models.map((m) => (typeof m === "string" ? m : m?.id)).filter(Boolean)
  }
  const res = await fetch(`${localGatewayBase()}/v1/magpie/agent-config`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${authKey || key}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const text = await res.text()
  let doc = null
  try {
    doc = JSON.parse(text)
  } catch {}
  if (!res.ok) {
    const msg = doc?.error?.message || doc?.message || text.slice(0, 300) || `HTTP ${res.status}`
    throw new Error(`Magpie 生成 ${agent} 配置失败：${msg}`)
  }
  if (!doc || !Array.isArray(doc.files)) throw new Error(`Magpie 生成 ${agent} 配置失败：返回格式不正确`)
  return doc
}
