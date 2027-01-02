import { randomUUID, timingSafeEqual } from "node:crypto"
import http from "node:http"
import { BRIDGE_INFO as SERVER_INFO } from "./bridge-info.mjs"

const PROTOCOL_VERSION = "2025-11-25"
const CAPABILITIES = { tools: { listChanged: true } }
const MAX_HTTP_BODY_BYTES = 16 * 1024 * 1024

const routes = new Map()
let sharedServer = null
let sharedPort = 0
let startPromise = null
let pendingRegistrations = 0

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isValidId(value) {
  return value === null
    || typeof value === "string"
    || (typeof value === "number" && Number.isFinite(value))
}

function tokensEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

function extractBearerToken(headerValue) {
  if (typeof headerValue !== "string") return ""
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim())
  return match ? match[1].trim() : ""
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body, "utf8"),
    "Cache-Control": "no-store",
    ...extraHeaders,
  })
  res.end(body)
}

function notifyRouteListWaiters(route, delayMs = 2) {
  if (!route || route.listWaiters.size === 0) return
  const fire = () => {
    for (const resolve of [...route.listWaiters]) resolve()
    route.listWaiters.clear()
  }
  if (delayMs <= 0) {
    fire()
    return
  }
  const timer = setTimeout(fire, delayMs)
  timer.unref?.()
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let totalBytes = 0
    let done = false

    const finish = (err, value) => {
      if (done) return
      done = true
      if (err) reject(err)
      else resolve(value)
    }

    req.on("data", chunk => {
      if (done) return
      totalBytes += chunk.length
      if (totalBytes > MAX_HTTP_BODY_BYTES) {
        const err = new Error("Payload too large")
        err.statusCode = 413
        finish(err)
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim()
      if (!raw) {
        finish(null, null)
        return
      }
      try {
        finish(null, JSON.parse(raw))
      } catch {
        const err = new Error("Parse error")
        err.statusCode = 400
        err.rpcCode = -32700
        finish(err)
      }
    })
    req.on("error", err => finish(err))
  })
}

function handleGetSse(route, req, res) {
  const sessionId = String(req.headers["mcp-session-id"] || "")
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  })
  res.flushHeaders?.()
  try {
    res.write(": connected\n\n")
  } catch {
    return
  }
  const stream = { res, sessionId }
  route.sseStreams.add(stream)
  const cleanup = () => {
    route.sseStreams.delete(stream)
  }
  res.on("close", cleanup)
  res.on("error", cleanup)
  req.on("error", cleanup)
}

function handleDelete(route, req, res) {
  const sessionId = String(req.headers["mcp-session-id"] || "")
  for (const stream of [...route.sseStreams]) {
    if (stream.sessionId === sessionId) {
      route.sseStreams.delete(stream)
      try { stream.res.end() } catch {}
    }
  }
  if (!res.writableEnded && !res.destroyed) {
    res.writeHead(200)
    res.end()
  }
}

async function handlePostRpc(route, req, res) {
  let msg
  try {
    msg = await readJsonBody(req)
  } catch (err) {
    if (err?.statusCode === 413) {
      sendJson(res, 413, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Payload too large" },
      })
      return
    }
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    })
    return
  }

  if (!isObject(msg) || typeof msg.method !== "string") {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: isValidId(msg?.id) ? msg.id : null,
      error: { code: -32600, message: "Invalid Request" },
    })
    return
  }

  const hasId = Object.hasOwn(msg, "id") && msg.id !== undefined
  if (hasId && !isValidId(msg.id)) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    })
    return
  }

  // JSON-RPC notifications (no id)
  if (!hasId) {
    if (msg.method === "notifications/cancelled") {
      const reqId = msg.params?.requestId
      if (reqId !== undefined) {
        const key = String(reqId)
        const active = route.inFlightCalls.get(key)
        if (active) {
          route.inFlightCalls.delete(key)
          active.cancel()
        }
      }
    }
    if (!res.writableEnded && !res.destroyed) {
      res.writeHead(202)
      res.end()
    }
    return
  }

  const id = msg.id

  if (msg.method === "initialize") {
    const mcpSessionId = randomUUID()
    const protocolVersion = typeof msg.params?.protocolVersion === "string" && msg.params.protocolVersion
      ? msg.params.protocolVersion
      : PROTOCOL_VERSION
    sendJson(
      res,
      200,
      {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: CAPABILITIES,
          serverInfo: SERVER_INFO,
        },
      },
      { "mcp-session-id": mcpSessionId },
    )
    return
  }

  if (msg.method === "ping") {
    sendJson(res, 200, { jsonrpc: "2.0", id, result: {} })
    return
  }

  if (msg.method === "tools/list") {
    route.toolsListed = true
    const owner = route.owner
    const tools = Array.isArray(owner?.tools) ? owner.tools : []
    res.once("finish", () => notifyRouteListWaiters(route, 2))
    sendJson(res, 200, { jsonrpc: "2.0", id, result: { tools } })
    return
  }

  if (msg.method === "tools/call") {
    const params = msg.params
    if (
      !isObject(params)
      || typeof params.name !== "string"
      || params.name.length === 0
      || (params.arguments !== undefined && !isObject(params.arguments))
    ) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Invalid params" },
      })
      return
    }

    const callKey = String(id)
    if (route.inFlightCalls.has(callKey)) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Duplicate request id" },
      })
      return
    }

    const owner = route.owner
    if (!owner || typeof owner._acceptMcpCall !== "function") {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: "No active turn" },
      })
      return
    }

    let settled = false
    let acceptedCall = null
    const entry = {
      cancel: () => {
        if (settled) return
        settled = true
        route.inFlightCalls.delete(callKey)
        acceptedCall?.cancel?.()
        sendJson(res, 200, {
          jsonrpc: "2.0",
          id,
          error: { code: -32800, message: "Request cancelled" },
        })
      },
    }

    const respond = payload => {
      if (settled) return
      settled = true
      route.inFlightCalls.delete(callKey)
      if (payload?.error) {
        sendJson(res, 200, { jsonrpc: "2.0", id, error: payload.error })
      } else {
        sendJson(res, 200, { jsonrpc: "2.0", id, result: payload?.result ?? { content: [] } })
      }
    }

    route.inFlightCalls.set(callKey, entry)
    acceptedCall = owner._acceptMcpCall(
      {
        name: params.name,
        arguments: params.arguments === undefined ? {} : params.arguments,
        meta: params._meta || {},
      },
      { respond },
    )
    if (!acceptedCall || acceptedCall.settled || settled) {
      route.inFlightCalls.delete(callKey)
      return
    }

    // Detect premature client disconnect (note: use res.on("close"), NOT req.on("close"),
    // because req emits "close" as soon as the POST body finishes reading).
    res.on("close", () => {
      if (!settled && !res.writableEnded) {
        settled = true
        route.inFlightCalls.delete(callKey)
        acceptedCall?.cancel?.()
      }
    })
    return
  }

  sendJson(res, 200, {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${msg.method}` },
  })
}

function handleHttpRequest(req, res) {
  let pathname = ""
  try {
    pathname = new URL(req.url || "/", "http://127.0.0.1").pathname
  } catch {
    res.writeHead(400)
    res.end()
    return
  }

  const match = /^\/mcp\/([^/]+)$/.exec(pathname)
  if (!match) {
    res.writeHead(404)
    res.end("Not Found")
    return
  }

  const route = routes.get(match[1])
  if (!route || route.closed) {
    res.writeHead(404)
    res.end("Not Found")
    return
  }

  const suppliedToken = extractBearerToken(req.headers.authorization)
  if (!tokensEqual(suppliedToken, route.token)) {
    res.writeHead(401)
    res.end("Unauthorized")
    return
  }

  if (req.method === "GET") {
    handleGetSse(route, req, res)
    return
  }
  if (req.method === "DELETE") {
    handleDelete(route, req, res)
    return
  }
  if (req.method === "POST") {
    void handlePostRpc(route, req, res)
    return
  }

  res.writeHead(405, { Allow: "GET, POST, DELETE" })
  res.end("Method Not Allowed")
}

async function ensureServerStarted() {
  if (sharedServer && sharedPort > 0) return sharedPort
  if (startPromise) return startPromise

  startPromise = new Promise((resolve, reject) => {
    const server = http.createServer(handleHttpRequest)
    server.keepAliveTimeout = 60_000
    server.once("error", err => {
      if (sharedServer === server) {
        sharedServer = null
        sharedPort = 0
      }
      startPromise = null
      reject(err)
    })
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      server.unref?.()
      sharedServer = server
      sharedPort = port
      startPromise = null
      resolve(port)
    })
  })
  return startPromise
}

function maybeCloseSharedServer() {
  if (routes.size > 0 || pendingRegistrations > 0) return
  const server = sharedServer
  sharedServer = null
  sharedPort = 0
  if (!server) return
  try { server.closeAllConnections?.() } catch {}
  try { server.close() } catch {}
}

function teardownRoute(route) {
  if (!route || route.closed) return
  route.closed = true
  routes.delete(route.routeId)
  route.owner = null
  for (const resolve of [...route.listWaiters]) resolve()
  route.listWaiters.clear()
  for (const active of [...route.inFlightCalls.values()]) {
    active.cancel()
  }
  route.inFlightCalls.clear()
  for (const stream of [...route.sseStreams]) {
    try { stream.res.end() } catch {}
    try { stream.res.destroy() } catch {}
  }
  route.sseStreams.clear()
  maybeCloseSharedServer()
}

export async function registerHttpMcpRoute(owner) {
  pendingRegistrations++
  let port
  try {
    port = await ensureServerStarted()
  } finally {
    pendingRegistrations--
  }

  const routeId = randomUUID()
  const token = randomUUID()
  const route = {
    routeId,
    token,
    owner,
    sseStreams: new Set(),
    inFlightCalls: new Map(),
    listWaiters: new Set(),
    closed: false,
  }
  routes.set(routeId, route)

  const url = `http://127.0.0.1:${port}/mcp/${routeId}`
  return {
    routeId,
    token,
    port,
    url,
    headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    get toolsListed() { return Boolean(route.toolsListed) },
    setOwner(nextOwner) {
      if (!route.closed) route.owner = nextOwner
    },
    async notifyToolsChanged({ waitMs = 500 } = {}) {
      if (route.closed) return false
      const payload = `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n\n`
      let sent = 0
      for (const stream of [...route.sseStreams]) {
        if (stream.res.writableEnded || stream.res.destroyed) {
          route.sseStreams.delete(stream)
          continue
        }
        try {
          stream.res.write(payload)
          sent++
        } catch {
          route.sseStreams.delete(stream)
        }
      }
      if (sent > 0 && waitMs > 0 && !route.closed) {
        await new Promise(resolve => {
          const onList = () => {
            clearTimeout(timer)
            route.listWaiters.delete(onList)
            resolve()
          }
          const timer = setTimeout(() => {
            route.listWaiters.delete(onList)
            resolve()
          }, waitMs)
          timer.unref?.()
          route.listWaiters.add(onList)
        })
      }
      return sent > 0
    },
    close() {
      teardownRoute(route)
    },
    closeSync() {
      teardownRoute(route)
    },
  }
}

export function closeAllHttpMcpSync() {
  for (const route of [...routes.values()]) {
    teardownRoute(route)
  }
  pendingRegistrations = 0
  maybeCloseSharedServer()
}

export function getHttpMcpStats() {
  return {
    routes: routes.size,
    listening: Boolean(sharedServer && sharedPort > 0),
    port: sharedPort,
  }
}
