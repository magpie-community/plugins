// The plugin's own state: ports, shares, tunnels and their settings. Only the
// non-secret half lives in state.json; Cloudflare API tokens and remote tunnel
// tokens live in secrets.json, written 0600 and never sent to the page whole.
import { join } from "node:path"
import { rename } from "node:fs/promises"
import { ensureDir, readJson, writeJsonAtomic, writeTextAtomic, removeFile, fileExists } from "./paths.mjs"
import { defaultsOrigin, defaultsRun, validateOrigin, validateRun } from "./schema.mjs"
import { HttpError, randomId } from "./util.mjs"

export const STATE_VERSION = 1

export function emptyState() {
  return {
    version: STATE_VERSION,
    settings: {
      launchMode: "ask", // ask | auto | off
      defaultShareMode: "quick", // quick | custom
      autoRestart: true,
      managedTunnelName: "magpie",
      cloudflaredPath: "",
      apiAccountId: "",
      logRetention: 2000,
      defaults: { run: defaultsRun(), origin: defaultsOrigin() }
    },
    ports: [],
    shares: [],
    tunnels: [],
    privateRoutes: [],
    vnets: []
  }
}

function today() {
  return new Date().toISOString()
}

function safeInt(v, def, min, max) {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeSettings(input) {
  const s = input && typeof input === "object" ? input : {}
  const out = {
    launchMode: ["ask", "auto", "off"].includes(s.launchMode) ? s.launchMode : "ask",
    defaultShareMode: ["quick", "custom"].includes(s.defaultShareMode) ? s.defaultShareMode : "quick",
    autoRestart: s.autoRestart !== false,
    managedTunnelName: String(s.managedTunnelName || "magpie").trim() || "magpie",
    cloudflaredPath: String(s.cloudflaredPath || ""),
    apiAccountId: String(s.apiAccountId || ""),
    logRetention: safeInt(s.logRetention, 2000, 100, 20000),
    defaults: { run: defaultsRun(), origin: defaultsOrigin() }
  }
  // A bad defaults block must not keep the page from opening: fall back to
  // the schema defaults instead of failing the whole state load.
  try {
    out.defaults.run = validateRun(s?.defaults?.run)
  } catch {}
  try {
    out.defaults.origin = validateOrigin(s?.defaults?.origin)
  } catch {}
  return out
}

function normalizePort(p) {
  const n = Number(p?.port)
  const port = Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0
  if (!port) return null
  return {
    port,
    label: String(p?.label ?? "").slice(0, 120),
    note: String(p?.note ?? "").slice(0, 500),
    createdAt: String(p?.createdAt || today())
  }
}

function normalizeTarget(t) {
  const kind = ["http", "https", "tcp", "ssh", "rdp", "unix", "hello_world"].includes(t?.kind) ? t.kind : "http"
  return {
    kind,
    url: String(t?.url || ""),
    path: String(t?.path || ""),
    label: String(t?.label || "").slice(0, 120)
  }
}

function normalizeShare(s) {
  const mode = s?.mode === "custom" ? "custom" : "quick"
  const out = {
    id: typeof s?.id === "string" && s.id ? s.id.slice(0, 80) : randomId("s"),
    label: String(s?.label || "").slice(0, 120),
    mode,
    target: normalizeTarget(s?.target),
    run: defaultsRun(),
    originRequest: defaultsOrigin(),
    autostart: s?.autostart === true,
    desired: s?.desired === "running" ? "running" : "stopped",
    createdAt: String(s?.createdAt || today()),
    updatedAt: String(s?.updatedAt || today()),
    quick: {
      lastUrl: String(s?.quick?.lastUrl || ""),
      lastUrlAt: Number(s?.quick?.lastUrlAt) || 0
    },
    custom: {
      hostname: String(s?.custom?.hostname || ""),
      path: String(s?.custom?.path || ""),
      tunnelId: String(s?.custom?.tunnelId || ""),
      routeId: String(s?.custom?.routeId || ""),
      dns: ["unknown", "none", "created", "error"].includes(s?.custom?.dns) ? s.custom.dns : "unknown",
      dnsMessage: String(s?.custom?.dnsMessage || "")
    }
  }
  try {
    out.run = validateRun(s?.run)
  } catch {}
  try {
    out.originRequest = validateOrigin(s?.originRequest)
  } catch {}
  return out
}

function normalizeRoute(r) {
  return {
    id: typeof r?.id === "string" && r.id ? r.id.slice(0, 80) : randomId("r"),
    hostname: String(r?.hostname || ""),
    path: String(r?.path || ""),
    service: String(r?.service || ""),
    originRequest: (() => {
      try {
        return validateOrigin(r?.originRequest)
      } catch {
        return defaultsOrigin()
      }
    })(),
    enabled: r?.enabled !== false,
    note: String(r?.note || "").slice(0, 300)
  }
}

function normalizeTunnel(t) {
  const out = {
    id: String(t?.id || "").slice(0, 80),
    name: String(t?.name || "").slice(0, 120),
    credentialsFile: String(t?.credentialsFile || ""),
    management: t?.management === "remote" ? "remote" : "local",
    autostart: t?.autostart === true,
    desired: t?.desired === "running" ? "running" : "stopped",
    run: defaultsRun(),
    originRequest: defaultsOrigin(),
    routes: Array.isArray(t?.routes) ? t.routes.map(normalizeRoute) : [],
    configFile: String(t?.configFile || ""),
    createdAt: String(t?.createdAt || today())
  }
  try {
    out.run = validateRun(t?.run)
  } catch {}
  try {
    out.originRequest = validateOrigin(t?.originRequest)
  } catch {}
  return out
}

function normalizeSecrets(input) {
  const s = input && typeof input === "object" ? input : {}
  const tokens = {}
  if (s.tunnelTokens && typeof s.tunnelTokens === "object") {
    for (const [k, v] of Object.entries(s.tunnelTokens)) if (typeof v === "string" && v) tokens[String(k)] = v
  }
  return { apiToken: typeof s.apiToken === "string" ? s.apiToken : "", tunnelTokens: tokens }
}

export function normalizeState(input) {
  const base = emptyState()
  if (!input || typeof input !== "object") return base
  const state = {
    version: STATE_VERSION,
    settings: normalizeSettings(input.settings),
    ports: (Array.isArray(input.ports) ? input.ports : []).map(normalizePort).filter(Boolean),
    shares: (Array.isArray(input.shares) ? input.shares : []).map(normalizeShare).slice(0, 300),
    tunnels: (Array.isArray(input.tunnels) ? input.tunnels : []).map(normalizeTunnel).slice(0, 300),
    privateRoutes: (Array.isArray(input.privateRoutes) ? input.privateRoutes : []).slice(0, 1000).map((r) => ({
      cidr: String(r?.cidr || ""),
      tunnelId: String(r?.tunnelId || ""),
      vnetId: String(r?.vnetId || ""),
      comment: String(r?.comment || ""),
      createdAt: String(r?.createdAt || today())
    })),
    vnets: (Array.isArray(input.vnets) ? input.vnets : []).slice(0, 300).map((v) => ({
      id: String(v?.id || ""),
      name: String(v?.name || ""),
      comment: String(v?.comment || ""),
      isDefault: v?.isDefault === true,
      createdAt: String(v?.createdAt || today())
    }))
  }
  return state
}

export function createStore(dataDir) {
  const stateFile = join(dataDir, "state.json")
  const secretsFile = join(dataDir, "secrets.json")
  let state = null
  let secrets = normalizeSecrets(null)
  let broken = null
  let chain = Promise.resolve()

  async function load() {
    await ensureDir(dataDir)
    let raw
    try {
      raw = await readJson(stateFile, undefined)
    } catch (e) {
      // Half-written or hand-edited JSON: move it aside so nothing is lost,
      // then run on defaults instead of refusing to open the page.
      broken = `state.json could not be read: ${String(e?.message || e)}`
      await rename(stateFile, `${stateFile}.broken-${Date.now()}`).catch(() => {})
      raw = undefined
    }
    if (raw === undefined) {
      state = emptyState()
      await save()
    } else {
      try {
        state = normalizeState(raw)
        if (raw?.version !== STATE_VERSION) await save()
      } catch (e) {
        broken = String(e?.message || e)
        state = emptyState()
      }
    }
    const rawSecrets = await readJson(secretsFile, undefined)
    if (rawSecrets !== undefined) {
      try {
        secrets = normalizeSecrets(rawSecrets)
      } catch {
        secrets = normalizeSecrets(null)
      }
    } else {
      await saveSecrets()
    }
    return state
  }

  function get() {
    if (!state) throw new Error("store not loaded")
    return state
  }

  function getSecrets() {
    return secrets
  }

  function save() {
    const snapshot = JSON.stringify(state, null, 2) + "\n"
    chain = chain.then(() => writeTextAtomic(stateFile, snapshot, 0o600)).catch((e) => {
      console.error("[cloudflare-tunnel] could not save state:", e?.message || e)
    })
    return chain
  }

  function saveSecrets() {
    const snapshot = JSON.stringify(secrets, null, 2) + "\n"
    chain = chain.then(() => writeTextAtomic(secretsFile, snapshot, 0o600)).catch((e) => {
      console.error("[cloudflare-tunnel] could not save secrets:", e?.message || e)
    })
    return chain
  }

  // Wait for everything queued so far to reach the disk; the API uses this
  // before answering, so a page that reads the file next sees the change.
  function flush() {
    return chain
  }

  // Every mutation goes through one serialized writer, so two clicks can't
  // interleave and leave half of each change on disk.
  function update(fn) {
    const result = fn(state)
    save()
    return result
  }

  function setSecrets(patch) {
    secrets = normalizeSecrets({ ...secrets, ...patch })
    saveSecrets()
    return secrets
  }

  function setApiToken(token) {
    secrets.apiToken = String(token || "")
    saveSecrets()
    return secrets
  }

  function apiToken() {
    return secrets.apiToken || ""
  }

  function setTunnelToken(id, token) {
    if (token) secrets.tunnelTokens[id] = token
    else delete secrets.tunnelTokens[id]
    saveSecrets()
    return secrets
  }

  function tunnelToken(id) {
    return secrets.tunnelTokens[id] || ""
  }

  function findShare(id) {
    return get().shares.find((s) => s.id === id) || null
  }

  function findTunnel(id) {
    return get().tunnels.find((t) => t.id === id || t.name === id) || null
  }

  async function reset() {
    state = emptyState()
    secrets = normalizeSecrets(null)
    await removeFile(stateFile)
    await removeFile(secretsFile)
    await save()
    await saveSecrets()
  }

  return {
    dataDir,
    stateFile,
    secretsFile,
    load,
    get,
    getSecrets,
    save,
    saveSecrets,
    flush,
    update,
    setSecrets,
    setApiToken,
    apiToken,
    setTunnelToken,
    tunnelToken,
    findShare,
    findTunnel,
    reset,
    broken: () => broken,
    hasApiToken: () => Boolean(secrets.apiToken),
    exists: () => fileExists(stateFile)
  }
}
