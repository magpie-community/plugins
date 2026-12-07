// The local service. magpie's page frame is sandboxed with connect-src 'none',
// so the page navigates here and this serves both the interface (app/) and the
// API it calls. Loopback only: the only thing it reaches is the OpenCode
// service on the same machine.
import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { dirname, join, normalize, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { resolveDataDir } from "./lib/paths.mjs"
import { createClient } from "./lib/opencode.mjs"
import { createTracker } from "./lib/tracker.mjs"
import { HttpError, errText, intIn, mimeOf, tokenOK as tokenMatches } from "./lib/util.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = join(HERE, "app")
const TOKEN_HEADER = "x-lo-token"
const BODY_LIMIT = 64 * 1024
const DEFAULT_PORT = 3499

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

export function createHandler({ portRef, token, tracker, prefs }) {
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

  const tokenOK = (req, url) => {
    const q = url.searchParams.get("k") || ""
    const got = String(req.headers[TOKEN_HEADER] || q)
    return tokenMatches(got, token)
  }

  // GET /api/stream — the wall as server-sent events: one `data:` frame with
  // the whole snapshot whenever anything changed, and a comment as a
  // heartbeat so a dead connection is noticed.
  function stream(res) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      ...SECURITY_HEADERS,
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    })
    res.write(": connected\n\n")
    let last = ""
    let closed = false
    const send = () => {
      if (closed) return
      const body = tracker.snapshot({ keepFinishedMs: prefs.keepFinished * 1000, truncate: prefs.truncate, maxWindows: prefs.maxWindows })
      const s = JSON.stringify(body)
      if (s === last) return
      last = s
      try {
        res.write(`data: ${s}\n\n`)
      } catch {}
    }
    send()
    const beat = setInterval(() => {
      try {
        res.write(": beat\n\n")
      } catch {}
    }, 15000)
    beat.unref?.()
    // The tracker changes many times a second; write at most ~6 frames a second,
    // and nothing when nothing changed.
    const tick = setInterval(send, 160)
    tick.unref?.()
    const done = () => {
      if (closed) return
      closed = true
      clearInterval(beat)
      clearInterval(tick)
      try {
        res.end()
      } catch {}
    }
    res.on("close", done)
    res.on("error", done)
  }

  return async function handle(req, res) {
    const url = new URL(req.url || "/", "http://127.0.0.1")
    if (!hostOK(req) || !originOK(req)) return text(res, 403, "Live Output only serves its own page in magpie")
    const cors = () => {
      if (req.headers.origin) {
        res.setHeader("Access-Control-Allow-Origin", req.headers.origin === "null" ? "null" : req.headers.origin)
        res.setHeader("Vary", "Origin")
      }
    }
    if (req.method === "OPTIONS") {
      cors()
      res.setHeader("Access-Control-Allow-Headers", `${TOKEN_HEADER}, Content-Type`)
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
      res.setHeader("Access-Control-Allow-Private-Network", "true")
      res.writeHead(204)
      return res.end()
    }
    try {
      if (url.pathname.startsWith("/api/")) {
        if (url.pathname !== "/api/health" && !tokenOK(req, url)) {
          cors()
          return json(res, 403, { error: "stale token", reload: true })
        }
        cors()
        if (url.pathname === "/api/health") return json(res, 200, { ok: true, port: portRef.port })
        if (url.pathname === "/api/state" && req.method === "GET") {
          return json(res, 200, { ...tracker.snapshot({ keepFinishedMs: prefs.keepFinished * 1000, truncate: prefs.truncate, maxWindows: prefs.maxWindows }), prefs })
        }
        if (url.pathname === "/api/stream" && req.method === "GET") return stream(res)
        if (url.pathname === "/api/settings" && req.method === "POST") {
          const body = await readBody(req)
          // 0 means "everything": no tail, the whole turn as it was produced.
          if (body.truncate !== undefined) prefs.truncate = intIn(body.truncate, prefs.truncate, 0, 200_000)
          if (body.keepFinished !== undefined) prefs.keepFinished = intIn(body.keepFinished, prefs.keepFinished, 0, 3600)
          if (body.maxWindows !== undefined) prefs.maxWindows = intIn(body.maxWindows, prefs.maxWindows, 1, 60)
          return json(res, 200, { ok: true, prefs })
        }
        if (url.pathname === "/api/refresh" && req.method === "POST") {
          await tracker.poll({ seeds: true }).catch(() => {})
          return json(res, 200, { ...tracker.snapshot({ keepFinishedMs: prefs.keepFinished * 1000, truncate: prefs.truncate, maxWindows: prefs.maxWindows }), prefs })
        }
        return json(res, 404, { error: "no such endpoint" })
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
          .replace("<head>", `<head>\n<meta name="lo-token" content="${token}">`)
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
      if (!res.headersSent) return json(res, e?.status || 500, { error: errText(e) })
      try {
        res.end()
      } catch {}
    }
  }
}

export async function serve(options = {}) {
  // port 0 asks the OS for a free port (tests); anything else must be > 0.
  const wanted = options.port === 0 ? 0 : Number(options.port) > 0 ? Number(options.port) : DEFAULT_PORT
  const dataDir = resolveDataDir(options.directory, process.env)
  const client = createClient({ env: process.env })
  const tracker = createTracker({ client, log: (m) => console.log("[live-output]", m) })
  const prefs = {
    // 0 is "everything": the whole turn, nothing cut off.
    truncate: intIn(options.truncate, 0, 0, 200_000),
    keepFinished: intIn(options.keepFinished, 90, 0, 3600),
    maxWindows: intIn(options.maxWindows, 24, 1, 60)
  }
  const token = randomBytes(32).toString("hex")
  const portRef = { port: wanted }
  const handler = createHandler({ portRef, token, tracker, prefs })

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
  await tracker.start()
  return { server, port: portRef.port, dataDir, tracker, client, token, prefs }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.LIVE_OUTPUT_PORT) || DEFAULT_PORT
  serve({ port })
    .then((info) => console.log(`live-output on http://127.0.0.1:${info.port}/`))
    .catch((e) => {
      console.error("live-output could not start:", errText(e))
      process.exit(1)
    })
}
