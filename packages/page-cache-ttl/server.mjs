import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { analyzeUsage, filterGroups } from "./lib/analyze.mjs"
import { normalizeSettings } from "./lib/keepalive.mjs"
import { keepalivePaths, readSettings, readStatus, writeObserved, writeSettings } from "./lib/keepalive-files.mjs"
import { usageLog } from "./lib/paths.mjs"
import { readUsageFile } from "./lib/usage.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP = path.join(HERE, "app")
const TOKEN_HEADER = "x-cache-ttl-token"
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
}

function json(res, code, body) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
  res.end(JSON.stringify(body))
}

function text(res, code, body) {
  res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" })
  res.end(body)
}

function sameToken(given, wanted) {
  if (typeof given !== "string" || Buffer.byteLength(given) !== Buffer.byteLength(wanted)) return false
  return timingSafeEqual(Buffer.from(given), Buffer.from(wanted))
}

function htmlAttr(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]))
}

// pageCsp is the policy for the page itself. Magpie frames a plugin page
// sandboxed to scripts alone, so the page runs in an opaque origin and
// WebKit resolves 'self' to opaque: its own app.js, style.css and /api
// fetches are all refused, and the page stays a static shell (#1500 in
// page-usage-board). Name the service's loopback origin explicitly, for
// every kind of load, as that page does; a wildcard port covers tests that
// bind an ephemeral one.
export function pageCsp(port) {
  const loop = Number.isInteger(port) && port > 0
    ? `http://127.0.0.1:${port} http://localhost:${port}`
    : "http://127.0.0.1:* http://localhost:*"
  return `default-src 'self' data:; script-src 'self' ${loop}; style-src 'self' ${loop}; img-src 'self' data: ${loop}; font-src 'self' data: ${loop}; connect-src 'self' ${loop}; object-src 'none'; base-uri 'none'; frame-ancestors *`
}

export function createHandler(options = {}) {
  const usageFile = usageLog(options)
  const keepalive = keepalivePaths(process.env, options.configDir || path.dirname(usageFile))
  const settingsFile = readSettings(keepalive.settings)
  const statusFile = readStatus(keepalive.status)
  const token = options.token || randomBytes(24).toString("base64url")
  const port = Number.isInteger(options.port) && options.port > 0 ? options.port : 3497
  const clock = typeof options.now === "function" ? options.now : options.now === undefined ? Date.now : () => new Date(options.now).getTime()
  const cache = new Map()
  const pending = new Map()

  const hostOK = (req) => {
    const host = String(req.headers.host || "").toLowerCase()
    if (!host) return false
    if (port === 0 || options.port === 0) return /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`
  }
  const originOK = (req) => {
    const origin = req.headers.origin
    if (!origin || origin === "null") return true
    return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`
  }
  // The token arrives in a header only: a URL is written to proxy logs and
  // browser history, and a key must never reach one.
  const tokenOK = (req) => sameToken(String(req.headers[TOKEN_HEADER] || ""), token)
  const cors = (req, res) => {
    const origin = req.headers.origin
    if (origin) res.setHeader("Access-Control-Allow-Origin", origin === "null" ? "null" : origin)
    res.setHeader("Vary", "Origin")
  }

  async function computeSummary(url) {
    const days = [1, 7, 30].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30
    const filters = {
      provider: url.searchParams.get("provider") || "",
      account: url.searchParams.get("account") || "",
      model: url.searchParams.get("model") || "",
    }
    let fileStat
    try { fileStat = await stat(usageFile) } catch {}
    const key = `${days}:${fileStat?.size ?? 0}:${fileStat?.mtimeMs ?? 0}:${JSON.stringify(filters)}`
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < 30_000) return hit.value
    if (pending.has(key)) return pending.get(key)
    const work = (async () => {
      const now = clock()
      const source = await readUsageFile(usageFile, { since: now - days * 86_400_000, now })
      if (source.error && source.error.code !== "ENOENT") throw source.error
      const result = analyzeUsage(source.rows, { days, now })
      try { writeObserved(keepalive.observed, result.groups, result.generatedAt) } catch {}
      result.groups = filterGroups(result.groups, filters)
      result.totals = {
        ...result.totals,
        groups: result.groups.length,
        usableRows: result.groups.reduce((sum, group) => sum + group.calls, 0),
        hitPairs: result.groups.reduce((sum, group) => sum + group.observed.hitSamples, 0),
        missPairs: result.groups.reduce((sum, group) => sum + group.observed.missSamples, 0),
      }
      result.source = { usageFile, exists: source.exists, parseErrors: source.parseErrors }
      cache.set(key, { at: Date.now(), value: result })
      if (cache.size > 4) cache.delete(cache.keys().next().value)
      return result
    })()
    pending.set(key, work)
    try { return await work } finally { pending.delete(key) }
  }

  return async function handle(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")
    let url
    try { url = new URL(req.url || "/", "http://127.0.0.1") } catch { return text(res, 400, "bad request") }
    if (!hostOK(req) || !originOK(req)) return text(res, 403, "Cache TTL only serves its own page in Magpie")
    if (req.method === "OPTIONS") {
      cors(req, res)
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
      res.setHeader("Access-Control-Allow-Headers", `${TOKEN_HEADER}, content-type`)
      res.setHeader("Access-Control-Allow-Private-Network", "true")
      res.writeHead(204)
      return res.end()
    }
    if (req.method === "POST") {
      if (url.pathname !== "/api/keepalive") return text(res, 405, "method not allowed")
      cors(req, res)
      if (!tokenOK(req)) return json(res, 403, { error: "missing or stale page token" })
      let raw = ""
      try {
        for await (const chunk of req) {
          raw += chunk
          if (Buffer.byteLength(raw) > 16_384) return json(res, 413, { error: "settings too large" })
        }
      } catch { return json(res, 400, { error: "unreadable settings" }) }
      let parsed
      try { parsed = JSON.parse(raw) } catch { return json(res, 400, { error: "settings are not JSON" }) }
      const settings = normalizeSettings(parsed)
      try { writeSettings(keepalive.settings, settings) } catch (error) { return json(res, 500, { error: String(error?.message || error) }) }
      return json(res, 200, { settings })
    }
    if (req.method !== "GET" && req.method !== "HEAD") return text(res, 405, "method not allowed")
    try {
      if (url.pathname === "/api/health") return json(res, 200, { ok: true, service: "cache-ttl", usageFileExists: Boolean(await stat(usageFile).catch(() => null)) })
      if (url.pathname.startsWith("/api/")) {
        cors(req, res)
        if (!tokenOK(req)) return json(res, 403, { error: "missing or stale page token" })
        if (url.pathname === "/api/keepalive") {
          return json(res, 200, {
            settings: settingsFile() || normalizeSettings(null),
            status: statusFile(),
          })
        }
        if (url.pathname === "/api/summary") return json(res, 200, await computeSummary(url))
        return json(res, 404, { error: "not found" })
      }
      let relative
      try { relative = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1)) } catch { return text(res, 400, "bad path") }
      const full = path.resolve(APP, relative)
      if (!full.startsWith(APP + path.sep)) return text(res, 400, "bad path")
      const content = await readFile(full).catch(() => null)
      if (!content) return text(res, 404, "not found")
      const ext = path.extname(full).toLowerCase()
      const headers = { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-store" }
      if (full === path.join(APP, "index.html")) {
        headers["Content-Security-Policy"] = pageCsp(port)
        const html = content.toString("utf8").replace("<head>", `<head>\n<meta name="cache-ttl-token" content="${htmlAttr(token)}">`)
        res.writeHead(200, headers)
        return res.end(html)
      }
      // Magpie's frame is sandboxed to scripts alone, so the page's own
      // module script and stylesheet are fetched from an opaque origin with
      // Origin: null; a module load is a CORS request and fails without
      // this header. The files carry no secret.
      headers["Access-Control-Allow-Origin"] = "*"
      res.writeHead(200, headers)
      res.end(req.method === "HEAD" ? undefined : content)
    } catch (error) {
      json(res, 500, { error: String(error?.message || error) })
    }
  }
}

export function startServer(options = {}) {
  const port = Number.isInteger(options.port) && options.port >= 0 ? options.port : 3497
  const server = createServer(createHandler({ ...options, port }))
  const ready = new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once("error", onError)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError)
      resolve(server.address().port)
    })
  })
  return { server, port, ready }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const started = startServer({ port: Number(process.env.CACHE_TTL_PORT) || 3497 })
  started.ready.then((port) => {
    console.log(`Cache TTL on http://127.0.0.1:${port}/`)
  }).catch((error) => {
    console.error(`Cache TTL not started: ${error.message}`)
    process.exit(1)
  })
}
