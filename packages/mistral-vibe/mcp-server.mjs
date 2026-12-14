#!/usr/bin/env node
// The MCP server vibe-acp starts (stdio) for the tools of the request in
// hand. It owns no tool: each tools/list and tools/call goes over a
// localhost connection to the plugin (VIBE_BRIDGE_CONTROL_PORT, with
// VIBE_BRIDGE_TOKEN), which answers a call with the client's own
// tool_result. The same relay as agy-cli's mcp-server.mjs (MIT), cut down
// to what Vibe asks: it lists a server's tools once per process, so there
// is no list_changed watch here.
import net from "node:net"

const SERVER_INFO = { name: "opencode-mistral-vibe-auth", version: "0.1.0" }
const CONTROL_PORT = Number(process.env.VIBE_BRIDGE_CONTROL_PORT)
const CONTROL_TOKEN = process.env.VIBE_BRIDGE_TOKEN || ""
const CONTROL_HOST = "127.0.0.1"

// calls in flight, by their JSON-RPC id: their control socket, so a
// notifications/cancelled can drop it
const calls = new Map()
let buffer = ""

function send(message) {
  try {
    process.stdout.write(JSON.stringify(message) + "\n")
  } catch {}
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value })
}

function failure(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } })
}

// control asks the plugin once: one line out, one line back.
function control(payload, onSocket) {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(CONTROL_PORT) || CONTROL_PORT <= 0 || !CONTROL_TOKEN) {
      reject(new Error("the plugin's bridge isn't configured"))
      return
    }
    const socket = net.createConnection({ host: CONTROL_HOST, port: CONTROL_PORT })
    onSocket?.(socket)
    let data = ""
    let done = false
    const finish = (fn, value) => {
      if (done) return
      done = true
      try { socket.destroy() } catch {}
      fn(value)
    }
    socket.setEncoding("utf8")
    socket.on("connect", () => socket.write(JSON.stringify({ ...payload, token: CONTROL_TOKEN }) + "\n"))
    socket.on("data", (chunk) => {
      data += chunk
      const nl = data.indexOf("\n")
      if (nl === -1) return
      try {
        finish(resolve, JSON.parse(data.slice(0, nl)))
      } catch {
        finish(reject, new Error("the plugin's bridge answered in a form this server doesn't know"))
      }
    })
    socket.on("error", (error) => finish(reject, error))
    socket.on("close", () => finish(reject, new Error("the plugin's bridge closed the call")))
  })
}

async function handle(message) {
  const { id, method, params } = message
  const hasId = id !== undefined && id !== null
  switch (method) {
    case "initialize":
      result(id, {
        protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      })
      return
    case "notifications/initialized":
      return
    case "notifications/cancelled": {
      const socket = calls.get(params?.requestId)
      if (socket) {
        calls.delete(params.requestId)
        try { socket.destroy() } catch {}
      }
      return
    }
    case "ping":
      if (hasId) result(id, {})
      return
    case "tools/list":
      try {
        const answer = await control({ kind: "list" })
        result(id, { tools: Array.isArray(answer?.tools) ? answer.tools : [] })
      } catch (error) {
        failure(id, -32603, String(error?.message || error))
      }
      return
    case "tools/call": {
      try {
        const answer = await control(
          { kind: "call", name: String(params?.name || ""), arguments: params?.arguments ?? {} },
          (socket) => calls.set(id, socket),
        )
        calls.delete(id)
        if (answer?.error) {
          result(id, { content: [{ type: "text", text: String(answer.error) }], isError: true })
          return
        }
        result(id, {
          content: Array.isArray(answer?.content) ? answer.content : [{ type: "text", text: "" }],
          isError: answer?.isError === true,
        })
      } catch (error) {
        calls.delete(id)
        result(id, { content: [{ type: "text", text: String(error?.message || error) }], isError: true })
      }
      return
    }
    default:
      if (hasId) failure(id, -32601, `${method} is not supported`)
  }
}

process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  buffer += chunk
  let nl
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      continue
    }
    if (message && typeof message === "object" && typeof message.method === "string") handle(message)
  }
})
process.stdin.on("end", () => {
  for (const socket of calls.values()) {
    try { socket.destroy() } catch {}
  }
  process.exit(0)
})
process.stdout.on("error", () => process.exit(0))
