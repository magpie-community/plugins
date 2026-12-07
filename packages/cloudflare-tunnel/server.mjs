// The local service. magpie's page frame is sandboxed with connect-src 'none',
// so the page navigates here and this serves both the interface (app/) and the
// API it calls. Loopback only: everything it touches is the user's own machine.
import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { dirname, join, normalize, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { resolveCloudflaredDir, resolveDataDir } from "./lib/paths.mjs"
import { createStore } from "./lib/store.mjs"
import { createCloudflared } from "./lib/cloudflared.mjs"
import { createSupervisor } from "./lib/supervisor.mjs"
import { createCloudflareApi } from "./lib/cloudflare-api.mjs"
import { defaultsOrigin, defaultsRun, schemaForPage, validateOrigin, validateRouteInput, validateRun } from "./lib/schema.mjs"
import { detectedPorts, probe } from "./lib/ports.mjs"
import { HttpError, errText, mimeOf, normalizeHostname, normalizeHttpTarget, normalizePath, normalizeService, openExternal, parsePort, randomId, tokenOK as tokenMatches } from "./lib/util.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = join(HERE, "app")
const TOKEN_HEADER = "x-cft-token"
const BODY_LIMIT = 1024 * 1024

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store"
}

function json(res, code, body, extra = {}) {
  const text = JSON.stringify(body)
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...extra })
  res.end(text)
}

function text(res, code, body, extra = {}) {
  res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS, ...extra })
  res.end(body)
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (b) => {
      size += b.length
      if (size > BODY_LIMIT) {
        reject(new HttpError(413, "the request body is too large"))
        req.destroy()
        return
      }
      chunks.push(b)
    })
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      if (!raw.trim()) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new HttpError(400, "the request body is not JSON"))
      }
    })
    req.on("error", reject)
  })
}

function num(v, def = 0) {
  const n = Number(v)
  return Number.isFinite(n) ? n : def
}

function tunnelNameOK(name) {
  return /^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$/.test(String(name || ""))
}

export function createApp({ store, supervisor, cloudflared, api, dataDir, portRef }) {
  let tunnelCache = { at: 0, rows: [], error: "" }
  let tunnelLoading = null

  async function cloudTunnelList(force = false) {
    const now = Date.now()
    if (!force && tunnelCache.at && now - tunnelCache.at < 15000) return tunnelCache
    if (tunnelLoading) return tunnelLoading
    tunnelLoading = (async () => {
      try {
        if (!(await cloudflared.loggedIn())) {
          tunnelCache = { at: now, rows: [], error: "not signed in to Cloudflare" }
          return tunnelCache
        }
        const rows = await cloudflared.listTunnels()
        tunnelCache = { at: Date.now(), rows, error: "" }
      } catch (e) {
        tunnelCache = { at: now, rows: tunnelCache.rows || [], error: errText(e) }
      } finally {
        tunnelLoading = null
      }
      return tunnelCache
    })()
    return tunnelLoading
  }

  function shareRow(share) {
    const runtime = supervisor.publicRun(`share:${share.id}`)
    const tunnelRuntime = share.custom?.tunnelId ? supervisor.publicRun(`tunnel:${share.custom.tunnelId}`) : null
    return {
      ...share,
      originRequest: { ...defaultsOrigin(), ...share.originRequest },
      run: { ...defaultsRun(), ...share.run },
      runtime,
      tunnelRuntime
    }
  }

  function tunnelRow(t, cloudById) {
    const cloud = cloudById.get(t.id)
    const runtime = supervisor.publicRun(`tunnel:${t.id}`)
    return {
      ...t,
      routeCount: (t.routes || []).length,
      inCloud: Boolean(cloud),
      connections: cloud ? cloud.connections : 0,
      connectors: cloud ? cloud.connectors : [],
      cloudCreatedAt: cloud ? cloud.createdAt : "",
      runtime,
      shares: store.get().shares.filter((s) => s.mode === "custom" && s.custom.tunnelId === t.id).map((s) => s.id)
    }
  }

  // A named tunnel the plugin can use for custom hostnames. It is created on
  // Cloudflare only when the user actually adds a custom domain.
  async function ensureManagedTunnel(preferredName, { create = true } = {}) {
    if (!(await cloudflared.loggedIn())) {
      throw new HttpError(400, "sign in to Cloudflare first: a custom hostname needs an account and a zone on it.")
    }
    const name = String(preferredName || store.get().settings.managedTunnelName || "magpie").trim()
    if (!tunnelNameOK(name)) throw new HttpError(400, "a tunnel name may use lowercase letters, digits and dashes")
    const existing = store.get().tunnels.find((t) => t.name === name)
    if (existing) {
      if (!existing.credentialsFile || !(await cloudflared.findCredentials(existing.id))) {
        const cred = await cloudflared.findCredentials(existing.id)
        if (cred) store.update((s) => { const t = s.tunnels.find((x) => x.id === existing.id); if (t) t.credentialsFile = cred })
      }
      return existing
    }
    const cloud = await cloudTunnelList(true)
    const remote = (cloud.rows || []).find((t) => t.name === name)
    if (remote) {
      const cred = await cloudflared.findCredentials(remote.id)
      const row = {
        id: remote.id,
        name,
        credentialsFile: cred,
        management: "local",
        autostart: false,
        desired: "stopped",
        run: { ...defaultsRun() },
        originRequest: { ...defaultsOrigin() },
        routes: [],
        configFile: "",
        createdAt: new Date().toISOString()
      }
      store.update((s) => s.tunnels.push(row))
      return row
    }
    if (!create) throw new HttpError(404, `no tunnel named ${name}`)
    const made = await cloudflared.createTunnel(name)
    if (!made.id) throw new HttpError(502, "cloudflared created the tunnel but printed no id")
    const cred = made.credentialsFile || (await cloudflared.findCredentials(made.id))
    const row = {
      id: made.id,
      name,
      credentialsFile: cred,
      management: "local",
      autostart: false,
      desired: "stopped",
      run: { ...defaultsRun() },
      originRequest: { ...defaultsOrigin() },
      routes: [],
      configFile: "",
      createdAt: new Date().toISOString()
    }
    store.update((s) => s.tunnels.push(row))
    tunnelCache.at = 0
    return row
  }

  async function createShare(body) {
    const mode = body?.mode === "custom" ? "custom" : "quick"
    const targetUrl = mode === "quick" ? normalizeHttpTarget(body?.target?.url) : normalizeService(body?.target?.url)
    const kind = /^https:\/\//.test(targetUrl) ? "https" : /^http:\/\//.test(targetUrl) ? "http" : targetUrl.split(":")[0]
    const label = String(body?.label || "").slice(0, 120)
    const share = {
      id: randomId("s"),
      label: label || targetUrl.replace(/^https?:\/\//, ""),
      mode,
      target: { kind, url: targetUrl, path: "", label: label || "" },
      run: validateRun(body?.run),
      originRequest: validateOrigin(body?.originRequest),
      autostart: body?.autostart === true,
      desired: "stopped",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      quick: { lastUrl: "", lastUrlAt: 0 },
      custom: { hostname: "", path: "", tunnelId: "", routeId: "", dns: "unknown", dnsMessage: "" }
    }
    if (mode === "custom") {
      const hostname = normalizeHostname(body?.hostname)
      const path = normalizePath(body?.path)
      const tunnel = body?.tunnelId ? store.findTunnel(body.tunnelId) : await ensureManagedTunnel(body?.tunnelName)
      if (!tunnel) throw new HttpError(400, "that tunnel does not exist")
      share.custom = { hostname, path, tunnelId: tunnel.id, routeId: "", dns: "none", dnsMessage: "" }
      share.label = label || hostname
    }
    store.update((s) => s.shares.push(share))
    if (mode === "custom" && body?.createDns !== false) {
      try {
        const r = await cloudflared.routeDns(share.custom.tunnelId, share.custom.hostname, { overwrite: body?.dnsOverwrite === true })
        store.update((s) => {
          const sh = s.shares.find((x) => x.id === share.id)
          if (sh) {
            sh.custom.dns = "created"
            sh.custom.dnsMessage = errText(r).slice(0, 300)
          }
        })
        tunnelCache.at = 0
      } catch (e) {
        store.update((s) => {
          const sh = s.shares.find((x) => x.id === share.id)
          if (sh) {
            sh.custom.dns = "error"
            sh.custom.dnsMessage = errText(e).slice(0, 300)
          }
        })
      }
    }
    const created = store.findShare(share.id)
    if (body?.start !== false) {
      try {
        await supervisor.startShare(share.id)
      } catch (e) {
        // The share exists; the card shows the reason it did not start.
        store.update((s) => {
          const sh = s.shares.find((x) => x.id === share.id)
          if (sh) sh.updatedAt = new Date().toISOString()
        })
        created.startError = errText(e)
      }
    }
    return { share: shareRow(store.findShare(share.id)), startError: created.startError || "" }
  }

  const routes = []
  const route = (method, pattern, handler, { public: pub = false } = {}) => {
    routes.push({ method, pattern, handler, public: pub })
  }

  // --- health ------------------------------------------------------------

  route("GET", "/api/health", async () => ({ ok: true, service: "cloudflare-tunnel" }), { public: true })

  // --- overview & schema -------------------------------------------------

  route("GET", "/api/overview", async () => {
    const state = store.get()
    const version = await cloudflared.version()
    const runtime = supervisor.statusMap()
    const rows = state.shares.map(shareRow)
    return {
      app: { version: "0.1.0", port: portRef.port, dataDir, cloudflaredDir: resolveCloudflaredDir(process.env) },
      cloudflared: version,
      loggedIn: await cloudflared.loggedIn(),
      certPath: cloudflared.certPath(),
      hasApiToken: store.hasApiToken(),
      settings: state.settings,
      ports: state.ports,
      shares: rows,
      tunnels: state.tunnels.map((t) => tunnelRow(t, new Map())),
      counts: {
        shares: rows.length,
        running: rows.filter((r) => r.runtime.status === "running").length,
        tunnels: state.tunnels.length,
        ports: state.ports.length,
        privateRoutes: state.privateRoutes.length
      },
      runtime,
      pendingAutostart: supervisor.pendingAutostart(),
      autostartCandidates: supervisor.autostartCandidates(),
      tunnelCache: { age: tunnelCache.at ? Date.now() - tunnelCache.at : -1, error: tunnelCache.error, rows: tunnelCache.rows }
    }
  })

  route("GET", "/api/schema", async () => schemaForPage())

  // --- settings ----------------------------------------------------------

  route("GET", "/api/settings", async () => ({
    settings: store.get().settings,
    hasApiToken: store.hasApiToken(),
    apiTokenMasked: store.hasApiToken() ? api.masked() : "",
    cloudflared: await cloudflared.version(),
    certPath: cloudflared.certPath(),
    loggedIn: await cloudflared.loggedIn(),
    dataDir
  }))

  route("PATCH", "/api/settings", async ({ body }) => {
    const patch = body && typeof body === "object" ? body : {}
    if (patch.apiToken !== undefined) {
      const token = String(patch.apiToken || "").trim()
      store.setApiToken(token)
      api.clearCache()
    }
    const next = store.update((s) => {
      const st = s.settings
      if (["ask", "auto", "off"].includes(patch.launchMode)) st.launchMode = patch.launchMode
      if (["quick", "custom"].includes(patch.defaultShareMode)) st.defaultShareMode = patch.defaultShareMode
      if (typeof patch.autoRestart === "boolean") st.autoRestart = patch.autoRestart
      if (typeof patch.managedTunnelName === "string" && patch.managedTunnelName.trim()) st.managedTunnelName = patch.managedTunnelName.trim()
      if (typeof patch.cloudflaredPath === "string") st.cloudflaredPath = patch.cloudflaredPath.trim()
      if (typeof patch.apiAccountId === "string") st.apiAccountId = patch.apiAccountId.trim()
      if (patch.logRetention !== undefined) {
        const n = Math.round(num(patch.logRetention, st.logRetention))
        st.logRetention = Math.max(100, Math.min(20000, n))
      }
      if (patch.defaults && typeof patch.defaults === "object") {
        if (patch.defaults.run) st.defaults.run = validateRun({ ...st.defaults.run, ...patch.defaults.run })
        if (patch.defaults.origin) st.defaults.origin = validateOrigin({ ...st.defaults.origin, ...patch.defaults.origin })
      }
      return st
    })
    cloudflared.resetCache()
    return { settings: next, hasApiToken: store.hasApiToken() }
  })

  route("POST", "/api/settings/token/verify", async () => {
    if (!store.hasApiToken()) return { ok: false, error: "no token saved" }
    try {
      return { ...(await api.verify()), accounts: await api.accounts() }
    } catch (e) {
      return { ok: false, error: errText(e) }
    }
  })

  // --- cloudflared & login ----------------------------------------------

  route("GET", "/api/cloudflared", async () => ({
    ...(await cloudflared.version()),
    loggedIn: await cloudflared.loggedIn(),
    certPath: cloudflared.certPath(),
    login: cloudflared.loginState()
  }))

  route("GET", "/api/account/login", async () => ({
    ...cloudflared.loginState(),
    loggedIn: await cloudflared.loggedIn(),
    certPath: cloudflared.certPath()
  }))

  route("POST", "/api/account/login", async () => {
    const state = await cloudflared.startLogin()
    return { ...state, loggedIn: await cloudflared.loggedIn() }
  })

  route("DELETE", "/api/account/login", async () => {
    await cloudflared.cancelLogin()
    return cloudflared.loginState()
  })

  // --- ports -------------------------------------------------------------

  route("GET", "/api/ports", async () => store.get().ports)

  route("GET", "/api/ports/detected", async () => {
    const rows = await detectedPorts()
    const saved = new Map(store.get().ports.map((p) => [p.port, p]))
    return rows.map((r) => ({
      ...r,
      saved: saved.get(r.port) || null,
      usedBy: store
        .get()
        .shares.filter((s) => {
          try {
            const u = new URL(s.target.url)
            return Number(u.port || (u.protocol === "https:" ? 443 : 80)) === r.port
          } catch {
            return false
          }
        })
        .map((s) => ({ id: s.id, label: s.label, mode: s.mode }))
    }))
  })

  route("POST", "/api/ports", async ({ body }) => {
    const port = parsePort(body?.port)
    if (store.get().ports.some((p) => p.port === port)) throw new HttpError(409, `port ${port} is already saved`)
    const row = {
      port,
      label: String(body?.label || "").slice(0, 120),
      note: String(body?.note || "").slice(0, 500),
      createdAt: new Date().toISOString()
    }
    store.update((s) => s.ports.push(row))
    return row
  })

  route("PATCH", "/api/ports/:port", async ({ params, body }) => {
    const port = parsePort(params.port)
    let found = null
    store.update((s) => {
      const p = s.ports.find((x) => x.port === port)
      if (p) {
        if (body?.label !== undefined) p.label = String(body.label).slice(0, 120)
        if (body?.note !== undefined) p.note = String(body.note).slice(0, 500)
        found = { ...p }
      }
    })
    if (!found) throw new HttpError(404, "no such port")
    return found
  })

  route("DELETE", "/api/ports/:port", async ({ params }) => {
    const port = parsePort(params.port)
    store.update((s) => {
      s.ports = s.ports.filter((x) => x.port !== port)
    })
    return { ok: true }
  })

  route("POST", "/api/ports/:port/test", async ({ params, body }) => {
    const port = parsePort(params.port)
    return probe(port, { path: String(body?.path || "/") })
  })

  // --- shares ------------------------------------------------------------

  route("GET", "/api/shares", async () => store.get().shares.map(shareRow))

  route("POST", "/api/shares", async ({ body }) => createShare(body))

  route("PATCH", "/api/shares/:id", async ({ params, body }) => {
    const id = params.id
    const before = store.findShare(id)
    if (!before) throw new HttpError(404, "no such share")
    const wasRunning = supervisor.publicRun(`share:${id}`).status === "running" || supervisor.publicRun(`tunnel:${before.custom.tunnelId}`).status === "running"
    store.update((s) => {
      const sh = s.shares.find((x) => x.id === id)
      if (!sh) return
      if (body?.label !== undefined) sh.label = String(body.label).slice(0, 120)
      if (body?.autostart !== undefined) sh.autostart = body.autostart === true
      if (body?.target?.url !== undefined) {
        const url = sh.mode === "quick" ? normalizeHttpTarget(body.target.url) : normalizeService(body.target.url)
        sh.target.url = url
        sh.target.kind = /^https:/.test(url) ? "https" : /^http:/.test(url) ? "http" : url.split(":")[0]
      }
      if (body?.run !== undefined) sh.run = validateRun({ ...sh.run, ...body.run })
      if (body?.originRequest !== undefined) sh.originRequest = validateOrigin({ ...sh.originRequest, ...body.originRequest })
      if (body?.custom && sh.mode === "custom") {
        if (body.custom.hostname !== undefined) sh.custom.hostname = normalizeHostname(body.custom.hostname)
        if (body.custom.path !== undefined) sh.custom.path = normalizePath(body.custom.path)
        if (body.custom.tunnelId !== undefined && body.custom.tunnelId) {
          const t = s.tunnels.find((x) => x.id === body.custom.tunnelId)
          if (!t) throw new HttpError(400, "that tunnel does not exist")
          sh.custom.tunnelId = t.id
        }
      }
      sh.updatedAt = new Date().toISOString()
    })
    const after = store.findShare(id)
    if (wasRunning) {
      await supervisor.stopShare(id)
      try {
        await supervisor.startShare(id)
      } catch (e) {
        return { share: shareRow(after), warning: errText(e) }
      }
    }
    return { share: shareRow(store.findShare(id)) }
  })

  route("DELETE", "/api/shares/:id", async ({ params }) => {
    const share = store.findShare(params.id)
    if (!share) throw new HttpError(404, "no such share")
    await supervisor.stopShare(share.id)
    store.update((s) => {
      s.shares = s.shares.filter((x) => x.id !== share.id)
    })
    return { ok: true }
  })

  route("POST", "/api/shares/:id/start", async ({ params }) => {
    const r = await supervisor.startShare(params.id)
    return { share: shareRow(store.findShare(params.id)), runtime: r }
  })

  route("POST", "/api/shares/:id/stop", async ({ params }) => {
    await supervisor.stopShare(params.id)
    return { share: shareRow(store.findShare(params.id)) }
  })

  route("POST", "/api/shares/:id/restart", async ({ params }) => {
    await supervisor.stopShare(params.id)
    const r = await supervisor.startShare(params.id)
    return { share: shareRow(store.findShare(params.id)), runtime: r }
  })

  route("GET", "/api/shares/:id/logs", async ({ params, url }) => ({
    lines: await supervisor.logs(`share:${params.id}`, num(url.searchParams.get("tail"), 400))
  }))

  // Turn a quick share into a stable custom hostname, without losing its
  // target or settings.
  route("POST", "/api/shares/:id/convert", async ({ params, body }) => {
    const share = store.findShare(params.id)
    if (!share) throw new HttpError(404, "no such share")
    if (share.mode !== "quick") throw new HttpError(400, "this share already uses a custom hostname")
    const hostname = normalizeHostname(body?.hostname)
    const tunnel = body?.tunnelId ? store.findTunnel(body.tunnelId) : await ensureManagedTunnel(body?.tunnelName)
    if (!tunnel) throw new HttpError(400, "that tunnel does not exist")
    await supervisor.stopShare(share.id)
    store.update((s) => {
      const sh = s.shares.find((x) => x.id === share.id)
      if (sh) {
        sh.mode = "custom"
        sh.custom = { hostname, path: "", tunnelId: tunnel.id, routeId: "", dns: "none", dnsMessage: "" }
        sh.updatedAt = new Date().toISOString()
      }
    })
    let dns = "none"
    let message = ""
    try {
      const out = await cloudflared.routeDns(tunnel.id, hostname, { overwrite: body?.dnsOverwrite === true })
      dns = "created"
      message = errText(out).slice(0, 300)
      tunnelCache.at = 0
    } catch (e) {
      dns = "error"
      message = errText(e).slice(0, 300)
    }
    store.update((s) => {
      const sh = s.shares.find((x) => x.id === share.id)
      if (sh) {
        sh.custom.dns = dns
        sh.custom.dnsMessage = message
      }
    })
    try {
      await supervisor.startShare(share.id)
    } catch (e) {
      return { share: shareRow(store.findShare(share.id)), warning: errText(e) }
    }
    return { share: shareRow(store.findShare(share.id)) }
  })

  route("POST", "/api/shares/:id/dns", async ({ params, body }) => {
    const share = store.findShare(params.id)
    if (!share) throw new HttpError(404, "no such share")
    if (share.mode !== "custom") throw new HttpError(400, "only a custom hostname share has DNS")
    const hostname = normalizeHostname(body?.hostname || share.custom.hostname)
    const out = await cloudflared.routeDns(share.custom.tunnelId, hostname, { overwrite: body?.overwrite === true })
    store.update((s) => {
      const sh = s.shares.find((x) => x.id === params.id)
      if (sh) {
        sh.custom.dns = "created"
        sh.custom.dnsMessage = errText(out).slice(0, 300)
      }
    })
    tunnelCache.at = 0
    return { text: errText(out), share: shareRow(store.findShare(params.id)) }
  })

  // --- tunnels -----------------------------------------------------------

  route("GET", "/api/tunnels", async ({ url }) => {
    const cloud = await cloudTunnelList(url.searchParams.get("fresh") === "1")
    const byId = new Map((cloud.rows || []).map((t) => [t.id, t]))
    const local = store.get().tunnels.map((t) => tunnelRow(t, byId))
    const localIds = new Set(local.map((t) => t.id))
    const external = (cloud.rows || [])
      .filter((t) => !localIds.has(t.id))
      .map((t) => ({
        id: t.id,
        name: t.name,
        createdAt: t.createdAt,
        credentialsFile: "",
        management: "remote",
        autostart: false,
        desired: "stopped",
        run: { ...defaultsRun() },
        originRequest: { ...defaultsOrigin() },
        routes: [],
        configFile: "",
        routeCount: 0,
        inCloud: true,
        connections: t.connections,
        connectors: t.connectors,
        cloudCreatedAt: t.createdAt,
        external: true,
        runtime: { status: "external", pid: 0, url: "", error: "", startedAt: 0, restarts: 0 },
        shares: []
      }))
    return { local, external, error: cloud.error || "", age: cloud.at ? Date.now() - cloud.at : -1 }
  })

  route("POST", "/api/tunnels", async ({ body }) => {
    const name = String(body?.name || "").trim()
    if (!tunnelNameOK(name)) throw new HttpError(400, "a tunnel name may use lowercase letters, digits and dashes")
    if (store.get().tunnels.some((t) => t.name === name)) throw new HttpError(409, `a tunnel named ${name} is already here`)
    if (!(await cloudflared.loggedIn())) throw new HttpError(400, "sign in to Cloudflare first")
    const made = await cloudflared.createTunnel(name)
    if (!made.id) throw new HttpError(502, "cloudflared did not return a tunnel id")
    const cred = made.credentialsFile || (await cloudflared.findCredentials(made.id))
    const row = {
      id: made.id,
      name,
      credentialsFile: cred,
      management: "local",
      autostart: body?.autostart === true,
      desired: "stopped",
      run: validateRun(body?.run),
      originRequest: validateOrigin(body?.originRequest),
      routes: [],
      configFile: "",
      createdAt: new Date().toISOString()
    }
    if (body?.hostname) {
      const hostname = normalizeHostname(body.hostname)
      row.routes.push({
        id: randomId("r"),
        hostname,
        path: normalizePath(body?.path),
        service: normalizeService(body?.service || "http://127.0.0.1:8080"),
        originRequest: defaultsOrigin(),
        enabled: true,
        note: ""
      })
    }
    store.update((s) => s.tunnels.push(row))
    tunnelCache.at = 0
    return { tunnel: tunnelRow(store.findTunnel(row.id), new Map([[row.id, { connections: 0, connectors: [] }]])) }
  })

  route("POST", "/api/tunnels/import", async ({ body }) => {
    const id = String(body?.id || "").trim()
    if (!/^[0-9a-fA-F-]{16,}$/.test(id)) throw new HttpError(400, "that is not a tunnel id")
    if (store.findTunnel(id)) throw new HttpError(409, "that tunnel is already managed here")
    const cloud = await cloudTunnelList(true)
    const remote = (cloud.rows || []).find((t) => t.id === id)
    if (!remote) throw new HttpError(404, "no tunnel with that id in this account")
    const cred = await cloudflared.findCredentials(id)
    const row = {
      id,
      name: remote.name,
      credentialsFile: cred,
      management: "local",
      autostart: false,
      desired: "stopped",
      run: { ...defaultsRun() },
      originRequest: { ...defaultsOrigin() },
      routes: [],
      configFile: "",
      createdAt: new Date().toISOString()
    }
    store.update((s) => s.tunnels.push(row))
    return { tunnel: tunnelRow(row, new Map([[id, remote]])) }
  })

  route("PATCH", "/api/tunnels/:id", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    store.update((s) => {
      const t = s.tunnels.find((x) => x.id === tunnel.id)
      if (!t) return
      if (body?.autostart !== undefined) t.autostart = body.autostart === true
      if (body?.management === "remote" || body?.management === "local") t.management = body.management
      if (body?.run !== undefined) t.run = validateRun({ ...t.run, ...body.run })
      if (body?.originRequest !== undefined) t.originRequest = validateOrigin({ ...t.originRequest, ...body.originRequest })
      if (body?.credentialsFile !== undefined) t.credentialsFile = String(body.credentialsFile || "")
      if (body?.catchAll && typeof body.catchAll === "object") {
        t.catchAll = { service: normalizeService(body.catchAll.service || "http_status:404") }
        if (body.catchAll.hostname) t.catchAll.hostname = normalizeHostname(body.catchAll.hostname)
      }
    })
    return { tunnel: tunnelRow(store.findTunnel(tunnel.id), new Map()) }
  })

  route("DELETE", "/api/tunnels/:id", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    if (String(body?.confirm || "") !== tunnel.name) throw new HttpError(400, `type the tunnel's name (${tunnel.name}) to delete it`)
    await supervisor.stopTunnel(tunnel.id)
    if (body?.remote !== false && (await cloudflared.loggedIn())) {
      await cloudflared.deleteTunnel(tunnel.id, { force: body?.force === true })
      tunnelCache.at = 0
    }
    store.update((s) => {
      s.tunnels = s.tunnels.filter((x) => x.id !== tunnel.id)
      for (const sh of s.shares) if (sh.custom?.tunnelId === tunnel.id) sh.custom.tunnelId = ""
    })
    store.setTunnelToken(tunnel.id, "")
    return { ok: true }
  })

  route("POST", "/api/tunnels/:id/start", async ({ params }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    store.update((s) => {
      const t = s.tunnels.find((x) => x.id === tunnel.id)
      if (t) t.desired = "running"
    })
    return { runtime: await supervisor.startTunnel(tunnel.id), tunnel: tunnelRow(store.findTunnel(tunnel.id), new Map()) }
  })

  route("POST", "/api/tunnels/:id/stop", async ({ params }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    await supervisor.stopTunnel(tunnel.id)
    return { tunnel: tunnelRow(store.findTunnel(tunnel.id), new Map()) }
  })

  route("POST", "/api/tunnels/:id/restart", async ({ params }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    await supervisor.stopKey(`tunnel:${tunnel.id}`, { markStopped: false })
    store.update((s) => {
      const t = s.tunnels.find((x) => x.id === tunnel.id)
      if (t) t.desired = "running"
    })
    return { runtime: await supervisor.startTunnel(tunnel.id) }
  })

  route("POST", "/api/tunnels/:id/cleanup", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const out = await cloudflared.cleanupTunnel(tunnel.id, String(body?.connectorId || ""))
    return { text: errText(out) }
  })

  route("GET", "/api/tunnels/:id/info", async ({ params }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    return cloudflared.tunnelInfo(tunnel.id)
  })

  route("GET", "/api/tunnels/:id/token", async ({ params }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const saved = store.tunnelToken(tunnel.id)
    if (saved) return { token: saved, source: "saved" }
    const token = await cloudflared.tunnelToken(tunnel.id)
    return { token, source: "cloudflare" }
  })

  route("PUT", "/api/tunnels/:id/token", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const token = String(body?.token || "").trim()
    if (token && token.length < 20) throw new HttpError(400, "that does not look like a tunnel token")
    store.setTunnelToken(tunnel.id, token)
    return { saved: Boolean(token) }
  })

  route("GET", "/api/tunnels/:id/config", async ({ params }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    if (tunnel.configFile) {
      const yaml = await readFile(tunnel.configFile, "utf8").catch(() => "")
      if (yaml) return { yaml, file: tunnel.configFile }
    }
    const ingress = await supervisor.tunnelRules(tunnel.id)
    const { buildTunnelConfig } = await import("./lib/config.mjs")
    const yaml = buildTunnelConfig({
      tunnel,
      credentialsFile: tunnel.credentialsFile || "/path/to/credentials.json",
      ingress,
      originRequest: tunnel.originRequest
    })
    return { yaml, file: "" }
  })

  route("POST", "/api/tunnels/:id/validate", async ({ params }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    try {
      const file = await supervisor.ensureConfig(tunnel)
      return { ...(await cloudflared.validateIngress(file)), file }
    } catch (e) {
      return { ok: false, text: errText(e) }
    }
  })

  route("POST", "/api/tunnels/:id/rule", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const target = String(body?.url || "")
    if (!/^https?:\/\//.test(target)) throw new HttpError(400, "give a full https:// URL to test")
    const file = await supervisor.ensureConfig(tunnel)
    return cloudflared.ingressRule(file, target)
  })

  route("GET", "/api/tunnels/:id/logs", async ({ params, url }) => ({
    lines: await supervisor.logs(`tunnel:${store.findTunnel(params.id)?.id || params.id}`, num(url.searchParams.get("tail"), 400))
  }))

  // --- tunnel routes -----------------------------------------------------

  route("GET", "/api/tunnels/:id/routes", async ({ params }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    return tunnel.routes
  })

  route("POST", "/api/tunnels/:id/routes", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const rule = validateRouteInput(body)
    rule.id = randomId("r")
    rule.enabled = body?.enabled !== false
    rule.note = String(body?.note || "").slice(0, 300)
    store.update((s) => {
      const t = s.tunnels.find((x) => x.id === tunnel.id)
      if (t) t.routes.push(rule)
    })
    return rule
  })

  route("PATCH", "/api/tunnels/:id/routes/:routeId", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const existing = tunnel.routes.find((r) => r.id === params.routeId)
    if (!existing) throw new HttpError(404, "no such route")
    const merged = validateRouteInput({ ...existing, ...body, originRequest: { ...existing.originRequest, ...(body?.originRequest || {}) } })
    store.update((s) => {
      const t = s.tunnels.find((x) => x.id === tunnel.id)
      const r = t?.routes.find((x) => x.id === params.routeId)
      if (r) {
        Object.assign(r, merged)
        if (body?.enabled !== undefined) r.enabled = body.enabled === true
        if (body?.note !== undefined) r.note = String(body.note).slice(0, 300)
      }
    })
    return store.findTunnel(tunnel.id).routes.find((r) => r.id === params.routeId)
  })

  route("DELETE", "/api/tunnels/:id/routes/:routeId", async ({ params }) => {
    store.update((s) => {
      const t = s.tunnels.find((x) => x.id === params.id)
      if (t) t.routes = t.routes.filter((r) => r.id !== params.routeId)
    })
    return { ok: true }
  })

  route("POST", "/api/tunnels/:id/routes/reorder", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const order = Array.isArray(body?.order) ? body.order.map(String) : []
    store.update((s) => {
      const t = s.tunnels.find((x) => x.id === tunnel.id)
      if (!t) return
      const by = new Map(t.routes.map((r) => [r.id, r]))
      const next = order.map((id) => by.get(id)).filter(Boolean)
      for (const r of t.routes) if (!order.includes(r.id)) next.push(r)
      t.routes = next
    })
    return store.findTunnel(tunnel.id).routes
  })

  route("POST", "/api/tunnels/:id/dns", async ({ params, body }) => {
    const tunnel = store.findTunnel(params.id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const hostname = normalizeHostname(body?.hostname)
    const out = await cloudflared.routeDns(tunnel.id, hostname, { overwrite: body?.overwrite === true })
    tunnelCache.at = 0
    return { text: errText(out) }
  })

  // --- private network ---------------------------------------------------

  route("GET", "/api/private-routes", async ({ url }) => {
    if (url.searchParams.get("live") === "1") {
      try {
        const rows = await cloudflared.ipRoutes()
        store.update((s) => {
          s.privateRoutes = rows.map((r) => ({
            id: r.id,
            cidr: r.cidr,
            tunnelId: r.tunnelId,
            vnetId: r.vnetId,
            comment: r.comment,
            createdAt: r.createdAt
          }))
        })
        return { rows, live: true }
      } catch (e) {
        return { rows: store.get().privateRoutes, live: false, error: errText(e) }
      }
    }
    return { rows: store.get().privateRoutes, live: false }
  })

  route("POST", "/api/private-routes", async ({ body }) => {
    const cidr = String(body?.cidr || "").trim()
    if (!/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(cidr)) throw new HttpError(400, "give a CIDR such as 10.0.0.0/24")
    const tunnel = store.findTunnel(body?.tunnelId)
    if (!tunnel) throw new HttpError(400, "pick the tunnel that reaches this network")
    const out = await cloudflared.ipRouteAdd(cidr, tunnel.id, { vnet: body?.vnetId || "", comment: String(body?.comment || "") })
    return { text: errText(out) }
  })

  route("DELETE", "/api/private-routes/:id", async ({ params }) => {
    await cloudflared.ipRouteDelete(params.id)
    return { ok: true }
  })

  route("GET", "/api/vnets", async ({ url }) => {
    if (url.searchParams.get("live") === "1") {
      try {
        const rows = await cloudflared.vnets()
        store.update((s) => {
          s.vnets = rows
        })
        return { rows, live: true }
      } catch (e) {
        return { rows: store.get().vnets, live: false, error: errText(e) }
      }
    }
    return { rows: store.get().vnets, live: false }
  })

  route("POST", "/api/vnets", async ({ body }) => {
    const name = String(body?.name || "").trim()
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new HttpError(400, "a virtual network name may use letters, digits, _ and -")
    await cloudflared.vnetAdd(name, { comment: String(body?.comment || ""), makeDefault: body?.makeDefault === true })
    const rows = await cloudflared.vnets()
    store.update((s) => {
      s.vnets = rows
    })
    return rows
  })

  route("PATCH", "/api/vnets/:id", async ({ params, body }) => {
    await cloudflared.vnetUpdate(params.id, {
      name: String(body?.name || ""),
      comment: String(body?.comment || ""),
      makeDefault: body?.makeDefault === true
    })
    const rows = await cloudflared.vnets()
    store.update((s) => {
      s.vnets = rows
    })
    return rows
  })

  route("DELETE", "/api/vnets/:id", async ({ params }) => {
    await cloudflared.vnetDelete(params.id)
    store.update((s) => {
      s.vnets = s.vnets.filter((v) => v.id !== params.id && v.name !== params.id)
    })
    return { ok: true }
  })

  // --- DNS through the API token ----------------------------------------

  route("GET", "/api/zones", async () => ({ zones: await api.zones() }))

  route("GET", "/api/dns", async ({ url }) => {
    const zoneId = String(url.searchParams.get("zone") || "")
    if (!zoneId) throw new HttpError(400, "pick a zone first")
    return { records: await api.dnsRecords(zoneId, { name: url.searchParams.get("name") || "", type: url.searchParams.get("type") || "" }) }
  })

  route("POST", "/api/dns", async ({ body }) => {
    const hostname = normalizeHostname(body?.hostname)
    const tunnel = store.findTunnel(body?.tunnelId)
    const tunnelId = tunnel?.id || String(body?.tunnelId || "")
    if (!tunnelId) throw new HttpError(400, "pick the tunnel this record should point at")
    return api.createCname(hostname, tunnelId, { overwrite: body?.overwrite === true, proxied: body?.proxied !== false })
  })

  route("PATCH", "/api/dns/:zoneId/:recordId", async ({ params, body }) => {
    const patch = {}
    for (const k of ["content", "proxied", "ttl", "comment"]) if (body?.[k] !== undefined) patch[k] = body[k]
    return { record: await api.updateRecord(params.zoneId, params.recordId, patch) }
  })

  route("DELETE", "/api/dns/:zoneId/:recordId", async ({ params }) => {
    await api.deleteRecord(params.zoneId, params.recordId)
    return { ok: true }
  })

  // --- remotely managed tunnel configuration ----------------------------

  route("GET", "/api/remote-config/:accountId/:tunnelId", async ({ params }) => ({
    config: await api.tunnelConfig(params.accountId, params.tunnelId)
  }))

  route("PUT", "/api/remote-config/:accountId/:tunnelId", async ({ params, body }) => ({
    config: await api.putTunnelConfig(params.accountId, params.tunnelId, body?.config || {})
  }))

  // --- diagnostics -------------------------------------------------------

  route("POST", "/api/diagnostics/diag", async () => cloudflared.diag())

  route("POST", "/api/diagnostics/rule", async ({ body }) => {
    const tunnel = store.findTunnel(body?.tunnelId)
    if (!tunnel) throw new HttpError(400, "pick a tunnel")
    const target = String(body?.url || "")
    if (!/^https?:\/\//.test(target)) throw new HttpError(400, "give a full https:// URL")
    const file = await supervisor.ensureConfig(tunnel)
    return cloudflared.ingressRule(file, target)
  })

  // --- misc --------------------------------------------------------------

  route("POST", "/api/autostart", async ({ body }) => supervisor.decideAutostart(body?.start === true))

  route("POST", "/api/open", async ({ body }) => {
    openExternal(body?.url)
    return { ok: true }
  })

  route("POST", "/api/reset", async ({ body }) => {
    if (body?.confirm !== "reset") throw new HttpError(400, 'send {"confirm":"reset"} to wipe the plugin state')
    await supervisor.shutdown()
    await store.reset()
    return { ok: true }
  })

  // --- matching ----------------------------------------------------------

  function match(pattern, pathname) {
    if (!pattern.includes(":")) return pattern === pathname ? {} : null
    const a = pattern.split("/")
    const b = pathname.split("/")
    if (a.length !== b.length) return null
    const params = {}
    for (let i = 0; i < a.length; i++) {
      if (a[i].startsWith(":")) params[a[i].slice(1)] = decodeURIComponent(b[i])
      else if (a[i] !== b[i]) return null
    }
    return params
  }

  async function handleApi(req, res, url) {
    const pathname = url.pathname.replace(/\/+$/, "") || "/"
    let pathMatched = false
    for (const r of routes) {
      const params = match(r.pattern, pathname)
      if (!params) continue
      pathMatched = true
      if (r.method !== req.method) continue
      try {
        const body = req.method === "GET" || req.method === "DELETE" ? (await readBody(req).catch(() => ({}))) : await readBody(req)
        const result = await r.handler({ req, res, url, params, body })
        // Answer only once the change is on disk, so a test (or the next
        // request) that reads the file sees it.
        await store.flush()
        return json(res, 200, result ?? { ok: true })
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 500
        return json(res, status, { error: errText(e), field: e?.field || undefined, details: e?.existing || undefined })
      }
    }
    return json(res, pathMatched ? 405 : 404, { error: pathMatched ? "method not allowed" : "no such endpoint" })
  }

  function hostOK(req) {
    const host = String(req.headers.host || "").toLowerCase()
    const p = portRef.port
    return host === `127.0.0.1:${p}` || host === `localhost:${p}`
  }

  function originOK(req) {
    const o = req.headers.origin
    if (o === undefined || o === "null") return true
    const p = portRef.port
    return o === `http://127.0.0.1:${p}` || o === `http://localhost:${p}`
  }

  return { handleApi, hostOK, originOK }
}

export function createHandler({ portRef, token, store, supervisor, cloudflared, api, dataDir }) {
  // The port may be 0 until the socket is bound; the Host check follows it.
  const app = createApp({ store, supervisor, cloudflared, api, dataDir, portRef })

  const tokenOK = (req, url) => {
    const q = url.searchParams.get("k") || ""
    const got = String(req.headers[TOKEN_HEADER] || q)
    return tokenMatches(got, token)
  }

  return async function handle(req, res) {
    const url = new URL(req.url || "/", "http://127.0.0.1")
    if (!app.hostOK(req) || !app.originOK(req)) return text(res, 403, "Cloudflare Tunnel only serves its own page in magpie")
    const cors = () => {
      if (req.headers.origin) {
        res.setHeader("Access-Control-Allow-Origin", req.headers.origin === "null" ? "null" : req.headers.origin)
        res.setHeader("Vary", "Origin")
      }
    }
    if (req.method === "OPTIONS") {
      cors()
      res.setHeader("Access-Control-Allow-Headers", `${TOKEN_HEADER}, Content-Type`)
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
      res.setHeader("Access-Control-Allow-Private-Network", "true")
      res.writeHead(204)
      return res.end()
    }
    try {
      if (url.pathname.startsWith("/api/")) {
        const openRoute = url.pathname === "/api/health"
        if (!openRoute && !tokenOK(req, url)) {
          cors()
          return json(res, 403, { error: "stale token", reload: true }, {})
        }
        cors()
        return await app.handleApi(req, res, url)
      }
      if (req.method !== "GET" && req.method !== "HEAD") return text(res, 405, "method not allowed")
      let rel
      try {
        rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1))
      } catch {
        return text(res, 400, "bad path")
      }
      const full = normalize(join(APP, rel))
      if (!full.startsWith(APP + sep)) return text(res, 400, "bad path")
      const content = await readFile(full).catch(() => null)
      if (!content) return text(res, 404, "not found")
      const ext = full.slice(full.lastIndexOf(".")).toLowerCase()
      const csp = [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        `connect-src 'self' http://127.0.0.1:${portRef.port} http://localhost:${portRef.port}`,
        "font-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        // A `*` source matches network schemes only. magpie's desktop window on
        // macOS and Linux is wails://localhost, so the system WebKit refuses to
        // frame this document inside it and the page stays blank; Windows'
        // window is http://wails.localhost and a browser tab is http(s), which
        // `*` covers. `wails:` is what magpie's own pages (page-usage-board
        // 0.2.2, window-warmup 0.1.11) send beside it.
        "frame-ancestors * wails:"
      ].join("; ")
      if (full === join(APP, "index.html")) {
        const html = content
          .toString("utf8")
          .replace("<head>", `<head>\n<meta name="cft-token" content="${token}">`)
        res.writeHead(200, {
          "Content-Type": mimeOf(full),
          ...SECURITY_HEADERS,
          "Content-Security-Policy": csp
        })
        return res.end(html)
      }
      cors()
      res.writeHead(200, {
        "Content-Type": mimeOf(full),
        ...SECURITY_HEADERS,
        "Content-Security-Policy": "default-src 'none'; frame-ancestors * wails:"
      })
      res.end(content)
    } catch (e) {
      if (!res.headersSent) return json(res, 500, { error: errText(e) })
      try {
        res.end()
      } catch {}
    }
  }
}

export async function serve(options = {}) {
  // port 0 asks the OS for a free port (tests); anything else must be > 0.
  const wanted = options.port === 0 ? 0 : Number(options.port) > 0 ? Number(options.port) : 3498
  const dataDir = resolveDataDir(options.directory, process.env)
  const store = createStore(dataDir)
  await store.load()
  const cloudflared = createCloudflared({ store, dataDir })
  const supervisor = createSupervisor({ store, cloudflared, dataDir, log: (m) => console.log("[cloudflare-tunnel]", m) })
  await supervisor.init()
  const api = createCloudflareApi(store)
  const token = randomBytes(32).toString("hex")
  const portRef = { port: wanted }
  const handler = createHandler({ portRef, token, store, supervisor, cloudflared, api, dataDir })

  const server = createServer((req, res) => handler(req, res))
  await new Promise((resolve, reject) => {
    let tries = 0
    const attempt = () => server.listen(wanted, "127.0.0.1")
    server.once("listening", resolve)
    server.on("error", (e) => {
      // A previous host may still hold the port: wait for it, as magpie's own
      // page services do.
      if (e.code === "EADDRINUSE" && tries++ < 40) return setTimeout(attempt, 500)
      reject(e)
    })
    attempt()
  })
  portRef.port = server.address().port
  setTimeout(() => {
    supervisor.boot().catch((e) => console.error("[cloudflare-tunnel] autostart:", errText(e)))
  }, 300)
  return { server, port: portRef.port, dataDir, store, supervisor, token }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.CLOUDFLARE_TUNNEL_PORT) || 3498
  serve({ port }).then((info) => console.log(`cloudflare-tunnel on http://127.0.0.1:${info.port}/`))
}
