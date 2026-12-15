// The plugin's local page service: serves the UI over 127.0.0.1 and the small
// JSON API behind it. Started from the plugin host (index.mjs); a second host
// (one `magpie` CLI command starting its own host) attaches to the running one.

import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import { fileURLToPath } from "node:url"
import { Store } from "./store.mjs"
import { connectAgent, disconnectAgent, probeServer } from "./actions.mjs"
import { sshTransport } from "./remote.mjs"
import {
  candidateGatewayUrls,
  configDir,
  dataDir,
  gatewayKey,
  listModels,
  localGatewayBase,
  localGatewayPort,
  readDesktopSettings,
  requestAgentConfig,
} from "./gateway.mjs"
import { readSshConfigHosts } from "./sshconfig.mjs"
import {
  EXPOSE_KINDS,
  agentsRoot,
  assignAgentId,
  cleanupLegacy,
  ensureInstanceFiles,
  exposeKind,
  instancePaths,
  readExposedState,
  readInstanceMirror,
  registerExposedPlugins,
  removeInstanceDir,
  seedMirrorModel,
  writeExposedState,
} from "./expose.mjs"

const APP_ID = "magpie-ssh-agents"
const PROTOCOL = 1
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const TAG = "ssh-agents"

function version() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || "0.1.0"
  } catch {
    return "0.1.0"
  }
}
const VERSION = version()

function httpError(msg, status = 400) {
  const e = new Error(msg)
  e.status = status
  return e
}

function str(v) {
  return typeof v === "string" ? v.trim() : ""
}

// The page's token is kept across service restarts (plugin host restart,
// `magpie` CLI starting its own host, updates) so an already-open page keeps
// working instead of suddenly answering Unauthorized.
function loadToken(dir) {
  const file = path.join(dir, "token")
  const read = () => {
    try {
      const t = fs.readFileSync(file, "utf8").trim()
      if (/^[a-f0-9]{32,128}$/i.test(t)) return t
    } catch {}
    return ""
  }
  const existing = read()
  if (existing) return existing
  const fresh = crypto.randomBytes(24).toString("hex")
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, fresh + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" })
    return fresh
  } catch (e) {
    if (e?.code === "EEXIST") return read() || fresh
    return fresh
  }
}

export function createService(options = {}, deps = {}) {
  const store = new Store(deps.dataDir || dataDir())
  const uiDir = deps.uiDir || path.join(ROOT, "ui")
  const transportFactory = deps.transportFactory || ((server, cfg) => sshTransport(server, cfg))
  const requestAgentConfigFn = deps.requestAgentConfig || requestAgentConfig
  const listModelsFn = deps.listModels || listModels
  const candidatesFn = deps.candidateUrls || ((opts, server, settings) => candidateGatewayUrls(opts, server, settings))
  const token = deps.token || loadToken(store.dir)
  const logs = []
  const locks = new Map()
  const configDirPath = deps.configDir || configDir()
  try {
    cleanupLegacy(store.dir)
  } catch {}
  let exposeRunning = ""
  let exposeTickBusy = false
  let probeAllBusy = false

  function log(level, msg) {
    const line = `${TAG}: ${msg}`
    if (level === "error") console.error(line)
    else console.log(line)
    logs.push({ t: new Date().toISOString(), level, msg })
    if (logs.length > 120) logs.shift()
  }

  function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve()
    const run = prev.catch(() => {}).then(fn)
    const tail = run.catch(() => {})
    locks.set(key, tail)
    tail.then(() => {
      if (locks.get(key) === tail) locks.delete(key)
    })
    return run
  }

  function buildCfg(server) {
    const settings = readDesktopSettings()
    const { key } = gatewayKey(options, settings)
    const candidates = candidatesFn(options, server, settings)
    const cached = store.getProbe(server.id)
    return {
      server,
      gatewayKey: key,
      candidateUrls: candidates,
      preferredGatewayUrl: cached?.gateway?.preferred || "",
      hasCurl: cached?.remote && typeof cached.remote.hasCurl === "boolean" ? cached.remote.hasCurl : undefined,
      requestAgentConfig: requestAgentConfigFn,
    }
  }

  // ── expose: every agent found on an SSH server becomes an independent
  // Magpie agent plugin (e.g. "Codex · SSH <server>", id codex-ssh). Magpie
  // edits the agent's local mirror; this service syncs it to the server. ───

  const exposedRoot = agentsRoot(store.dir)

  function exposedInfo() {
    const state = readExposedState(store.dir)
    const out = []
    for (const entry of Object.values(state.agents)) {
      const meta = exposeKind(entry.kind)
      let serverName = entry.serverName || ""
      if (entry.serverId) {
        try {
          serverName = store.getServer(entry.serverId).name
        } catch {}
      }
      const mirror = entry.mirror ? readInstanceMirror(entry.mirror) : { ok: false, desired: { connected: false, model: "" } }
      out.push({
        id: entry.id,
        kind: entry.kind,
        name: meta?.name || entry.kind,
        icon: meta?.icon || "generic",
        displayName: entry.displayName || `${meta?.name || entry.kind} · SSH ${serverName}`,
        serverId: entry.serverId,
        serverName,
        desired: mirror.desired,
        current: entry.current || null,
        error: entry.error || "",
        lastAttemptAt: entry.lastAttemptAt || "",
        syncing: exposeRunning === entry.id,
      })
    }
    out.sort((a, b) => a.kind.localeCompare(b.kind) || a.serverName.localeCompare(b.serverName))
    return out
  }

  function reconcileExposed() {
    const dataDirPath = store.dir
    const state = readExposedState(dataDirPath)
    const agents = state.agents
    const servers = store.listServers()
    const serverById = new Map(servers.map((s) => [s.id, s]))
    const probesOk = new Set(servers.filter((s) => store.getProbe(s.id)?.ok === true).map((s) => s.id))

    const found = []
    for (const server of servers) {
      const probe = store.getProbe(server.id)
      if (!probe || probe.ok !== true) continue
      for (const meta of EXPOSE_KINDS) {
        const a = (probe.agents || []).find((x) => x.id === meta.kind)
        if (a && a.detected) found.push({ server, meta, summary: a })
      }
    }
    const foundKeys = new Set(found.map((f) => `${f.server.id}|${f.meta.kind}`))
    let changed = false

    for (const [id, entry] of Object.entries(agents)) {
      const server = serverById.get(entry.serverId)
      const gone = !server || (probesOk.has(entry.serverId) && !foundKeys.has(`${entry.serverId}|${entry.kind}`))
      if (gone) {
        removeInstanceDir(dataDirPath, id)
        delete agents[id]
        changed = true
      }
    }

    for (const f of found) {
      let entry = Object.values(agents).find((e) => e.serverId === f.server.id && e.kind === f.meta.kind)
      if (!entry) {
        const id = assignAgentId(f.meta, f.server, agents)
        entry = {
          id,
          kind: f.meta.kind,
          serverId: f.server.id,
          createdAt: new Date().toISOString(),
          current: null,
          error: "",
          lastAttemptAt: "",
          lastSignature: "",
        }
        agents[id] = entry
        changed = true
      }
      const displayName = `${f.meta.name} · SSH ${f.server.name}`
      const paths = instancePaths(dataDirPath, entry.id)
      const seedModel = String(f.summary?.connection?.model || "").trim()
      if (ensureInstanceFiles({ dataDir: dataDirPath, entry, meta: f.meta, server: f.server, displayName, seedModel })) changed = true
      if (entry.displayName !== displayName || entry.serverName !== f.server.name || entry.dir !== paths.dir || entry.mirror !== paths.mirror) {
        entry.displayName = displayName
        entry.serverName = f.server.name
        entry.dir = paths.dir
        entry.mirror = paths.mirror
        changed = true
      }
      if (seedMirrorModel(paths.mirror, seedModel)) changed = true
    }

    if (changed) writeExposedState(dataDirPath, { version: 1, agents })
    registerExposedPlugins(
      configDirPath,
      exposedRoot,
      Object.values(agents).map((e) => e.dir || instancePaths(dataDirPath, e.id).dir)
    )
    return { agents }
  }

  async function exposeConnect(server, model, agentKind) {
    const settings = readDesktopSettings()
    const { key } = gatewayKey(options, settings)
    if (!key) throw new Error("本机 Magpie 没有可用的网关密钥：请开启局域网共享或在插件选项中设置 gatewayKey")
    const candidates = candidatesFn(options, server, settings)
    const cached = store.getProbe(server.id)
    const models = await listModelsFn()
    const modelInfo = (models.models || []).find((m) => m.id === model)
    if (!modelInfo) throw new Error(models.error || `模型 ${model} 不在本机 Magpie 模型列表里`)
    const cfg = {
      server,
      gatewayKey: key,
      remoteKey: key,
      candidateUrls: candidates,
      preferredGatewayUrl: cached?.gateway?.preferred || "",
      hasCurl: cached?.remote && typeof cached.remote.hasCurl === "boolean" ? cached.remote.hasCurl : undefined,
      modelInfo,
      requestAgentConfig: requestAgentConfigFn,
    }
    return withLock(`server:${server.id}`, async () => {
      const res = await connectAgent(transportFactory(server, cfg), cfg, { agentId: agentKind, modelId: model, effort: "" })
      if (res.probe) store.setProbe(server.id, res.probe)
      return res
    })
  }

  async function exposeDisconnect(serverId, agentKind) {
    let server
    try {
      server = store.getServer(serverId)
    } catch {
      return null
    }
    const settings = readDesktopSettings()
    const { key } = gatewayKey(options, settings)
    const cfg = { server, gatewayKey: key, remoteKey: key, candidateUrls: [] }
    return withLock(`server:${serverId}`, async () => {
      const res = await disconnectAgent(transportFactory(server, cfg), cfg, { agentId: agentKind })
      if (res.probe) store.setProbe(serverId, res.probe)
      return res
    })
  }

  async function syncExposedEntry(id, { force = false } = {}) {
    const state = readExposedState(store.dir)
    const entry = state.agents[id]
    if (!entry) return
    const meta = exposeKind(entry.kind)
    if (!meta) return
    const mirror = readInstanceMirror(entry.mirror)
    if (!mirror.ok) return
    const desired = mirror.desired
    const signature = `${entry.serverId}|${desired.connected ? desired.model : ""}`
    const now = Date.now()
    if (!force && entry.lastSignature === signature && entry.error && entry.lastAttemptAt) {
      const age = now - new Date(entry.lastAttemptAt).getTime()
      if (Number.isFinite(age) && age >= 0 && age < 15000) return
    }
    const commit = (patch) => {
      const fresh = readExposedState(store.dir)
      if (!fresh.agents[id]) return
      fresh.agents[id] = { ...fresh.agents[id], ...patch }
      writeExposedState(store.dir, fresh)
    }
    const stamp = () => ({ lastSignature: signature, lastAttemptAt: new Date(now).toISOString() })
    let server = null
    try {
      server = store.getServer(entry.serverId)
    } catch {}
    if (!server) {
      commit({ error: "服务器已不存在", ...stamp() })
      return
    }
    const current = entry.current || null
    if (desired.connected) {
      if (current?.connected && current.serverId === entry.serverId && current.model === desired.model) {
        if (entry.error || entry.lastSignature !== signature) commit({ current, error: "", ...stamp() })
        return
      }
      const prevError = entry.error
      exposeRunning = id
      try {
        const res = await exposeConnect(server, desired.model, entry.kind)
        exposeRunning = ""
        commit({ current: { serverId: entry.serverId, connected: true, model: desired.model }, error: "", ...stamp() })
        log("info", `${entry.id} -> ${server.name}: ${desired.model} (${res?.gatewayUrl || ""})`)
      } catch (e) {
        exposeRunning = ""
        const msg = e?.message || String(e)
        commit({ current, error: msg, ...stamp() })
        if (prevError !== msg) log("error", `${entry.id}: ${msg}`)
      }
      return
    }
    if (current?.connected && current.serverId === entry.serverId) {
      try {
        await exposeDisconnect(entry.serverId, entry.kind)
        commit({ current: { serverId: entry.serverId, connected: false, model: "" }, error: "", ...stamp() })
        log("info", `${entry.id}: disconnected ${server.name}`)
      } catch (e) {
        const msg = e?.message || String(e)
        if (/不由本插件管理/.test(msg)) {
          commit({ current: { serverId: entry.serverId, connected: false, model: "" }, error: "", ...stamp() })
        } else {
          commit({ current, error: msg, ...stamp() })
          if (entry.error !== msg) log("error", `${entry.id}: ${msg}`)
        }
      }
    } else if (entry.lastSignature !== signature) {
      commit({ ...stamp() })
    }
  }

  async function exposeTick({ force = false } = {}) {
    if (exposeTickBusy) return
    exposeTickBusy = true
    try {
      await withLock("expose", async () => {
        reconcileExposed()
        const state = readExposedState(store.dir)
        for (const id of Object.keys(state.agents)) await syncExposedEntry(id, { force })
      })
    } finally {
      exposeTickBusy = false
    }
  }

  async function probeOne(id) {
    return withLock(`server:${id}`, async () => {
      const server = store.getServer(id)
      const cfg = buildCfg(server)
      try {
        const probe = await probeServer(transportFactory(server, cfg), cfg)
        store.setProbe(id, probe)
        const found = probe.agents.filter((a) => a.detected).map((a) => a.id)
        log("info", `probe ${server.name}: ${found.length ? found.join(", ") : "no agents"}`)
        return { ok: true, serverId: id, probe }
      } catch (e) {
        const err = e?.message || String(e)
        log("error", `probe ${server.name}: ${err}`)
        const failed = { ok: false, error: err, probedAt: new Date().toISOString(), remote: null, gateway: null, agents: [] }
        store.setProbe(id, failed)
        return { ok: false, serverId: id, error: err, probe: failed }
      }
    })
  }

  async function autoProbeAll({ onlyStale = false } = {}) {
    if (probeAllBusy) return
    probeAllBusy = true
    try {
      for (const server of store.listServers()) {
        const cached = store.getProbe(server.id)
        if (onlyStale && cached?.probedAt) {
          const age = Date.now() - new Date(cached.probedAt).getTime()
          if (Number.isFinite(age) && age >= 0 && age < 5 * 60 * 1000) continue
        }
        await probeOne(server.id)
        try {
          reconcileExposed()
        } catch (e) {
          log("error", `expose reconcile: ${e?.message || e}`)
        }
      }
    } finally {
      probeAllBusy = false
    }
  }

  async function handleRescan() {
    await autoProbeAll({ onlyStale: false })
    reconcileExposed()
    return {
      ok: true,
      exposed: exposedInfo(),
      servers: store.listServers().map((s) => ({ ...s, probe: store.getProbe(s.id) })),
    }
  }

  function tokenOk(req) {
    const raw = req.headers.get("x-magpie-ssh-token") || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "")
    if (!raw) return false
    const a = Buffer.from(raw)
    const b = Buffer.from(token)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }

  function json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
    })
  }

  async function readBody(req) {
    const len = Number(req.headers.get("content-length") || 0)
    if (len > 256 * 1024) throw httpError("请求体太大", 413)
    const text = await req.text()
    if (text.length > 256 * 1024) throw httpError("请求体太大", 413)
    if (!text) return {}
    try {
      const v = JSON.parse(text)
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error()
      return v
    } catch {
      throw httpError("请求体不是合法的 JSON")
    }
  }

  function serveUi(url) {
    if (url.pathname === "/" || url.pathname === "/index.html") {
      let uiOrigin = ""
      const rawOrigin = url.searchParams.get("uiOrigin") || ""
      if (rawOrigin) {
        try {
          const u = new URL(rawOrigin)
          if (!["http:", "https:"].includes(u.protocol) || u.hostname.includes("*") || u.origin !== rawOrigin) throw new Error()
          uiOrigin = rawOrigin
        } catch {
          return new Response("Invalid uiOrigin", { status: 400 })
        }
      }
      const themeRaw = url.searchParams.get("theme") || ""
      const theme = themeRaw === "dark" || themeRaw === "light" ? themeRaw : ""
      const lang = (url.searchParams.get("lang") || "").slice(0, 24)
      let html
      try {
        html = fs.readFileSync(path.join(uiDir, "index.html"), "utf8")
      } catch {
        return new Response("UI files are missing", { status: 500 })
      }
      const nonce = crypto.randomBytes(16).toString("base64")
      const selfOrigin = `http://127.0.0.1:${service.port}`
      const origins = [...new Set([selfOrigin, ...(uiOrigin ? [uiOrigin] : [])])].join(" ")
      const cfg = { token, uiOrigin, theme, lang, version: VERSION }
      const tag = `<script nonce="${nonce}">window.__SSH_AGENTS__ = ${JSON.stringify(cfg).replaceAll("<", "\\u003c")};</script>`
      html = html.replace("</head>", `${tag}\n</head>`)
      const csp = [
        `default-src 'self' ${origins}`,
        `connect-src 'self' ${origins}`,
        `script-src 'self' ${origins} 'nonce-${nonce}'`,
        `style-src 'self' ${origins} 'unsafe-inline'`,
        `img-src 'self' ${origins} data:`,
        `object-src 'none'`,
        `base-uri 'none'`,
        `form-action 'none'`,
      ].join("; ")
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
          "content-security-policy": csp,
        },
      })
    }
    const files = {
      "/app.js": ["app.js", "text/javascript; charset=utf-8"],
      "/bridge.js": ["bridge.js", "text/javascript; charset=utf-8"],
      "/style.css": ["style.css", "text/css; charset=utf-8"],
      "/icon.svg": ["icon.svg", "image/svg+xml"],
    }
    const iconMatch = /^\/icons\/([a-z0-9_-]+)\.svg$/.exec(url.pathname)
    const hit = files[url.pathname] || (iconMatch ? [`icons/${iconMatch[1]}.svg`, "image/svg+xml"] : null)
    if (!hit) return new Response("Not found", { status: 404 })
    try {
      const body = fs.readFileSync(path.join(uiDir, hit[0]))
      return new Response(body, {
        headers: {
          "content-type": hit[1],
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "access-control-allow-origin": "*",
        },
      })
    } catch {
      return new Response("Not found", { status: 404 })
    }
  }

  async function handleBootstrap() {
    const settings = readDesktopSettings()
    const keyInfo = gatewayKey(options, settings)
    const models = await listModelsFn()
    return {
      app: APP_ID,
      version: VERSION,
      gateway: {
        localBase: localGatewayBase(),
        port: localGatewayPort(),
        lan: !!settings.lan,
        allowIPs: Array.isArray(settings.allowIPs) ? settings.allowIPs : [],
        hasKey: !!keyInfo.key,
        keySource: keyInfo.source,
        keyOverride: !!options?.gatewayKey,
        urlOverride: options?.gatewayUrl || "",
        candidateUrls: candidatesFn(options, null, settings),
      },
      servers: store.listServers().map((s) => ({ ...s, probe: store.getProbe(s.id) })),
      sshHosts: readSshConfigHosts(),
      models: models.models || [],
      modelsError: models.error || "",
      dataDir: store.dir,
      platform: process.platform,
      exposed: exposedInfo(),
      logs: logs.slice(-60),
    }
  }

  async function handleProbe(body) {
    const id = str(body.serverId)
    if (!id) throw httpError("缺少 serverId")
    const res = await probeOne(id)
    try {
      reconcileExposed()
    } catch (e) {
      log("error", `expose reconcile: ${e?.message || e}`)
    }
    service.exposeTick({ force: false }).catch(() => {})
    return { ...res, exposed: exposedInfo() }
  }

  async function handleConnect(body) {
    const id = str(body.serverId)
    const agentId = str(body.agent)
    const model = str(body.model)
    const effort = str(body.effort)
    if (!id || !agentId || !model) throw httpError("缺少 serverId、agent 或 model")
    return withLock(`server:${id}`, async () => {
      const server = store.getServer(id)
      const models = await listModelsFn()
      const modelInfo = (models.models || []).find((m) => m.id === model) || null
      if (!modelInfo) {
        if (models.error) throw httpError(models.error)
        throw httpError(`本机 Magpie 的模型列表里没有 ${model}`)
      }
      const cfg = buildCfg(server)
      cfg.modelInfo = modelInfo
      const result = await connectAgent(transportFactory(server, cfg), cfg, { agentId, modelId: model, effort })
      if (result.probe) store.setProbe(id, result.probe)
      if (result.probeError) log("error", `probe after connect ${server.name} ${agentId}: ${result.probeError}`)
      log("info", `connect ${server.name} ${agentId} -> ${model} @ ${result.gatewayUrl}`)
      return result
    })
  }

  async function handleDisconnect(body) {
    const id = str(body.serverId)
    const agentId = str(body.agent)
    if (!id || !agentId) throw httpError("缺少 serverId 或 agent")
    return withLock(`server:${id}`, async () => {
      const server = store.getServer(id)
      const cfg = buildCfg(server)
      const result = await disconnectAgent(transportFactory(server, cfg), cfg, { agentId })
      if (result.probe) store.setProbe(id, result.probe)
      log("info", `disconnect ${server.name} ${agentId}`)
      return result
    })
  }

  async function routeApi(req, url) {
    const method = req.method.toUpperCase()
    if (method === "GET" && url.pathname === "/api/bootstrap") return json(await handleBootstrap())
    if (method === "GET" && url.pathname === "/api/models") {
      const models = await listModelsFn({ force: url.searchParams.get("refresh") === "1" })
      return json({ models: models.models || [], error: models.error || "", at: models.at || 0 })
    }
    if (method === "GET" && url.pathname === "/api/ssh-hosts") return json({ hosts: readSshConfigHosts() })
    if (method === "GET" && url.pathname === "/api/logs") return json({ logs: logs.slice(-120) })
    if (method === "POST" && url.pathname === "/api/servers") {
      const body = await readBody(req)
      const servers = store.replaceServers(body.servers)
      log("info", `saved ${servers.length} server(s)`)
      try {
        reconcileExposed()
      } catch (e) {
        log("error", `expose reconcile: ${e?.message || e}`)
      }
      service.exposeTick({ force: false }).catch(() => {})
      return json({ ok: true, servers: servers.map((s) => ({ ...s, probe: store.getProbe(s.id) })), exposed: exposedInfo() })
    }
    if (method === "POST" && url.pathname === "/api/probe") return json(await handleProbe(await readBody(req)))
    if (method === "POST" && url.pathname === "/api/connect") return json(await handleConnect(await readBody(req)))
    if (method === "POST" && url.pathname === "/api/disconnect") return json(await handleDisconnect(await readBody(req)))
    if (method === "GET" && url.pathname === "/api/exposed") return json({ ok: true, exposed: exposedInfo() })
    if (method === "GET" && url.pathname === "/api/overview") {
      return json({
        ok: true,
        servers: store.listServers().map((s) => ({ ...s, probe: store.getProbe(s.id) })),
        exposed: exposedInfo(),
      })
    }
    if (method === "POST" && url.pathname === "/api/rescan") return json(await handleRescan())
    throw httpError("未找到接口", 404)
  }

  const service = {
    token,
    store,
    logs,
    exposeInfo: () => exposedInfo(),
    exposeTick: (opts) => exposeTick(opts),
    reconcileExposed: () => reconcileExposed(),
    autoProbeAll: (opts) => autoProbeAll(opts),
    port: Number.isInteger(deps.port) ? deps.port : 3489,
    async handle(req) {
      let url
      try {
        url = new URL(req.url)
      } catch {
        return new Response("Bad request", { status: 400 })
      }
      const host = req.headers.get("host") || ""
      const p = service.port
      if (host !== `127.0.0.1:${p}` && host !== `localhost:${p}`) {
        return new Response("Invalid host", { status: 403 })
      }
      const origin = req.headers.get("origin")
      if (origin && origin !== "null" && origin !== `http://127.0.0.1:${p}` && origin !== `http://localhost:${p}`) {
        return new Response("Invalid origin", { status: 403 })
      }
      const cors = {
        "access-control-allow-origin": origin || "*",
        "access-control-allow-headers": "Authorization, Content-Type, X-Magpie-SSH-Token",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        vary: "Origin",
        "cache-control": "no-store",
      }
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
      if (url.pathname === "/api/health") {
        return json({ app: APP_ID, protocol: PROTOCOL, version: VERSION, pid: process.pid }, 200, cors)
      }
      if (!url.pathname.startsWith("/api/")) return serveUi(url)
      if (!tokenOk(req)) return json({ error: "Unauthorized" }, 401, cors)
      try {
        const res = await routeApi(req, url)
        for (const [k, v] of Object.entries(cors)) res.headers.set(k, v)
        return res
      } catch (e) {
        const status = Number.isInteger(e?.status) ? e.status : 400
        if (!Number.isInteger(e?.status)) log("error", `${url.pathname}: ${e?.stack || e}`)
        return json({ error: e?.message || String(e) }, status, cors)
      }
    },
  }
  try {
    reconcileExposed()
  } catch {}
  return service
}

export async function startService(options = {}) {
  const rawPort = options?.port ?? process.env.MAGPIE_SSH_AGENTS_PORT ?? 3489
  const port = Number(rawPort)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid port: ${rawPort}`)

  if (port === 0) {
    const service = createService(options, { port: 0 })
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: (req) => service.handle(req) })
    service.port = server.port
    service.close = () => server.stop(true)
    return service
  }

  const healthy = async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(900) })
      if (!r.ok) return false
      const j = await r.json()
      return j?.app === APP_ID && j?.protocol === PROTOCOL
    } catch {
      return false
    }
  }
  if (await healthy()) return { attached: true, port, close() {} }

  const service = createService(options, { port })
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const server = Bun.serve({ hostname: "127.0.0.1", port, idleTimeout: 0, fetch: (req) => service.handle(req) })
      service.port = server.port
      const timer = setInterval(() => {
        service.exposeTick().catch((e) => console.error(`${TAG}: expose tick: ${e?.message || e}`))
      }, 1500)
      timer.unref?.()
      const rescan = setInterval(() => {
        service
          .autoProbeAll({ onlyStale: true })
          .then(() => service.exposeTick())
          .catch(() => {})
      }, 5 * 60 * 1000)
      rescan.unref?.()
      service.close = () => {
        clearInterval(timer)
        clearInterval(rescan)
        server.stop(true)
      }
      console.log(`${TAG}: serving on http://127.0.0.1:${port}`)
      const bootTimer = setTimeout(() => {
        service
          .autoProbeAll({ onlyStale: false })
          .then(() => service.exposeTick({ force: false }))
          .catch(() => {})
      }, 400)
      bootTimer.unref?.()
      return service
    } catch (e) {
      const busy = e?.code === "EADDRINUSE" || /in use|EADDRINUSE/i.test(String(e?.message || e))
      if (busy) {
        if (await healthy()) return { attached: true, port, close() {} }
        await Bun.sleep(250)
        continue
      }
      throw e
    }
  }
  throw new Error(`SSH Agents 服务无法监听 127.0.0.1:${port}（端口被占用）；可在插件选项里换一个 port`)
}
