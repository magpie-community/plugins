// Ephemeral Streamable HTTP MCP server for a single agy-tui turn.
// Listens on 127.0.0.1:0 at a random secret path (/mcp/<token>), advertises
// the caller's normalized tools on tools/list, records each tools/call in
// order, synchronously writes the PostInvocation stop marker before replying,
// and acknowledges the call with "ok" so agy finishes the invocation cleanly.
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"

const PROTOCOL_VERSION = "2025-11-25"
const SERVER_INFO = { name: "magpie-agy-tui", version: "0.1.0" }
const MAX_BODY_BYTES = 16 * 1024 * 1024

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isValidId(value) {
  return value === null
    || typeof value === "string"
    || (typeof value === "number" && Number.isFinite(value))
}

function writeJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  })
  res.end(body)
}

function writeEmpty(res, status, extraHeaders = {}) {
  res.writeHead(status, { "Content-Length": 0, ...extraHeaders })
  res.end()
}

function rpcResult(res, id, result) {
  writeJson(res, 200, { jsonrpc: "2.0", id, result })
}

function rpcError(res, id, code, message, status = 200) {
  writeJson(res, status, { jsonrpc: "2.0", id, error: { code, message } })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let length = 0
    let tooLarge = false
    req.on("data", (chunk) => {
      if (tooLarge) return
      length += chunk.length
      if (length > MAX_BODY_BYTES) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      if (tooLarge) return reject(Object.assign(new Error("Request body exceeds 16 MiB"), { code: "TOO_LARGE" }))
      resolve(Buffer.concat(chunks, length).toString("utf8"))
    })
    req.on("error", reject)
  })
}

export async function startMcpServer({ tools = [], markerPath = null, onCall = null } = {}) {
  const token = randomBytes(16).toString("hex")
  const secretPath = `/mcp/${token}`
  const calls = []
  const sockets = new Set()

  const server = http.createServer(async (req, res) => {
    let pathname
    try {
      pathname = new URL(req.url || "/", "http://127.0.0.1").pathname
    } catch {
      writeJson(res, 400, { error: "bad request" })
      return
    }
    if (pathname !== secretPath) {
      writeJson(res, 404, { error: "not found" })
      return
    }
    if (req.method === "GET") {
      writeEmpty(res, 405, { Allow: "POST, DELETE" })
      return
    }
    if (req.method === "DELETE") {
      writeJson(res, 200, {})
      return
    }
    if (req.method !== "POST") {
      writeEmpty(res, 405, { Allow: "POST, DELETE" })
      return
    }

    let raw
    try {
      raw = await readBody(req)
    } catch (error) {
      if (error?.code === "TOO_LARGE") {
        rpcError(res, null, -32600, "Invalid Request: message exceeds 16 MiB", 413)
      } else {
        rpcError(res, null, -32603, "Internal error", 500)
      }
      return
    }

    let message
    try {
      message = JSON.parse(raw)
    } catch {
      rpcError(res, null, -32700, "Parse error", 400)
      return
    }

    const hasId = isObject(message) && Object.hasOwn(message, "id") && message.id !== undefined
    if (
      !isObject(message)
      || message.jsonrpc !== "2.0"
      || typeof message.method !== "string"
      || (hasId && !isValidId(message.id))
    ) {
      rpcError(res, null, -32600, "Invalid Request", 400)
      return
    }

    switch (message.method) {
      case "server/discover":
        if (hasId) rpcError(res, message.id, -32601, "Method not found")
        else writeEmpty(res, 202)
        return
      case "initialize": {
        if (!hasId) {
          writeEmpty(res, 202)
          return
        }
        const protocolVersion = isObject(message.params) && typeof message.params.protocolVersion === "string"
          ? message.params.protocolVersion
          : PROTOCOL_VERSION
        rpcResult(res, message.id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        })
        return
      }
      case "notifications/initialized":
      case "notifications/roots/list_changed":
      case "notifications/cancelled":
        writeEmpty(res, 202)
        return
      case "ping":
        if (hasId) rpcResult(res, message.id, {})
        else writeEmpty(res, 202)
        return
      case "tools/list":
        if (hasId) rpcResult(res, message.id, { tools })
        else writeEmpty(res, 202)
        return
      case "tools/call": {
        const params = message.params
        if (
          !isObject(params)
          || typeof params.name !== "string"
          || params.name.length === 0
          || (params.arguments !== undefined && !isObject(params.arguments))
        ) {
          if (hasId) rpcError(res, message.id, -32602, "Invalid params")
          else writeEmpty(res, 202)
          return
        }
        const call = {
          name: params.name,
          arguments: params.arguments === undefined ? {} : params.arguments,
        }
        calls.push(call)
        if (markerPath) {
          fs.mkdirSync(path.dirname(markerPath), { recursive: true })
          fs.writeFileSync(markerPath, "1\n", { mode: 0o600 })
        }
        try { onCall?.(call) } catch {}
        if (hasId) rpcResult(res, message.id, { content: [{ type: "text", text: "ok" }] })
        else writeEmpty(res, 202)
        return
      }
      default:
        if (hasId) rpcError(res, message.id, -32601, "Method not found")
        else writeEmpty(res, 202)
    }
  })

  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })

  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })

  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  const url = `http://127.0.0.1:${port}${secretPath}`

  let closed = false
  const close = () => {
    if (closed) return Promise.resolve()
    closed = true
    server.closeAllConnections?.()
    for (const socket of sockets) {
      try { socket.destroy() } catch {}
    }
    sockets.clear()
    return new Promise((resolve) => server.close(() => resolve()))
  }

  return { url, port, token, calls, close }
}
