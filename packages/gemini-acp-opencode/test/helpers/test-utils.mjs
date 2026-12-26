import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { removeDirSafe } from "../../lib/opencode-cli.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const ROOT_DIR = path.resolve(__dirname, "..", "..")
export const PLUGIN_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version
export const MCP_SERVER_PATH = path.join(ROOT_DIR, "mcp-server.mjs")
export const MOCK_ACP_PATH = path.join(ROOT_DIR, "test", "fixtures", "mock-opencode-acp.mjs")

export async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 15, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() <= deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (err) {
      lastErr = err
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  const suffix = lastErr ? ` (${lastErr.message || lastErr})` : ""
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`)
}

export async function withEnv(overrides, fn) {
  const previous = new Map()
  for (const [key, val] of Object.entries(overrides)) {
    previous.set(key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined)
    if (val === undefined || val === null) {
      delete process.env[key]
    } else {
      process.env[key] = String(val)
    }
  }
  try {
    return await fn()
  } finally {
    for (const [key, prev] of previous) {
      if (prev === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = prev
      }
    }
  }
}

export async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  try {
    return await fn(dir)
  } finally {
    await removeDirSafe(dir)
  }
}

export function readJsonl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return []
  const raw = fs.readFileSync(filePath, "utf8")
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

export function parseSseText(raw) {
  const events = []
  const normalized = String(raw || "").replace(/\r\n/g, "\n")
  const blocks = normalized.split("\n\n")
  for (const block of blocks) {
    const trimmed = block.trim()
    if (!trimmed) continue
    let event = "message"
    const dataLines = []
    for (const line of trimmed.split("\n")) {
      if (line.startsWith(":")) continue
      if (line.startsWith("event:")) {
        event = line.slice(6).trim()
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim())
      }
    }
    const rawData = dataLines.join("\n")
    let data = rawData
    if (rawData) {
      try {
        data = JSON.parse(rawData)
      } catch {}
    }
    events.push({ event, data, rawData })
  }

  const text = events
    .filter(e => e.event === "content_block_delta" && e.data?.delta?.type === "text_delta")
    .map(e => e.data.delta.text || "")
    .join("")

  const thinking = events
    .filter(e => e.event === "content_block_delta" && e.data?.delta?.type === "thinking_delta")
    .map(e => e.data.delta.thinking || "")
    .join("")

  const toolUses = []
  const activeToolBlocks = new Map()
  for (const e of events) {
    if (e.event === "content_block_start" && e.data?.content_block?.type === "tool_use") {
      activeToolBlocks.set(e.data.index, {
        id: e.data.content_block.id,
        name: e.data.content_block.name,
        jsonParts: [],
        initialInput: e.data.content_block.input,
      })
    } else if (e.event === "content_block_delta" && e.data?.delta?.type === "input_json_delta") {
      const slot = activeToolBlocks.get(e.data.index)
      if (slot) slot.jsonParts.push(e.data.delta.partial_json || "")
    } else if (e.event === "content_block_stop") {
      const slot = activeToolBlocks.get(e.data?.index)
      if (slot) {
        activeToolBlocks.delete(e.data.index)
        const joined = slot.jsonParts.join("")
        let input = slot.initialInput ?? {}
        if (joined) {
          try {
            input = JSON.parse(joined)
          } catch {
            input = joined
          }
        }
        toolUses.push({ id: slot.id, name: slot.name, input })
      }
    }
  }

  const errors = events
    .filter(e => e.event === "error")
    .map(e => e.data?.error || e.data)

  let stopReason = null
  for (const e of events) {
    if (e.event === "message_delta" && e.data?.delta?.stop_reason) {
      stopReason = e.data.delta.stop_reason
    }
  }

  return { raw, events, text, thinking, toolUses, errors, stopReason }
}

export async function collectSseResponse(response) {
  const raw = await response.text()
  return parseSseText(raw)
}

export async function startMockControlServer({
  token = "test-bridge-token",
  tools = [],
  onList,
  onCall,
  onWatch,
  onRawConnection,
} = {}) {
  const requests = []
  const watchSockets = new Set()
  const allSockets = new Set()
  let currentTools = [...tools]

  const server = net.createServer(socket => {
    allSockets.add(socket)
    socket.on("close", () => {
      allSockets.delete(socket)
      watchSockets.delete(socket)
    })
    socket.on("error", () => {
      watchSockets.delete(socket)
    })

    if (onRawConnection) {
      const handled = onRawConnection(socket)
      if (handled === true) return
    }

    socket.setEncoding("utf8")
    let buf = ""
    let handled = false
    socket.on("data", async chunk => {
      if (handled) return
      buf += chunk
      const nl = buf.indexOf("\n")
      if (nl === -1) return
      handled = true
      const line = buf.slice(0, nl).trim()
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        socket.end(JSON.stringify({ error: { code: -32700, message: "Invalid JSON" } }) + "\n")
        return
      }
      requests.push(msg)

      if (token && msg.token !== token) {
        socket.end(JSON.stringify({ error: { code: -32001, message: "Unauthorized" } }) + "\n")
        return
      }

      if (msg.kind === "watch") {
        watchSockets.add(socket)
        socket.write(JSON.stringify({ result: { watching: true } }) + "\n")
        if (onWatch) await onWatch(socket, msg)
        return
      }

      if (msg.kind === "list") {
        if (onList) {
          const custom = await onList(msg, socket)
          if (custom === false) return
          if (custom !== undefined) {
            socket.end(JSON.stringify(custom) + "\n")
            return
          }
        }
        socket.end(JSON.stringify({ result: { tools: currentTools } }) + "\n")
        return
      }

      if (msg.kind === "call") {
        if (onCall) {
          const custom = await onCall(msg, socket)
          if (custom === false) return
          if (custom !== undefined) {
            socket.end(JSON.stringify(custom) + "\n")
            return
          }
        }
        socket.end(JSON.stringify({
          result: {
            content: [{ type: "text", text: `called:${msg.name}` }],
            isError: false,
          },
        }) + "\n")
        return
      }

      socket.end(JSON.stringify({ error: { code: -32601, message: `Unknown request kind: ${msg.kind}` } }) + "\n")
    })
  })

  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })

  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0

  return {
    port,
    token,
    requests,
    watchSockets,
    setTools(next) {
      currentTools = [...next]
    },
    pushToolsChanged() {
      const payload = JSON.stringify({ event: "tools_changed" }) + "\n"
      for (const sock of [...watchSockets]) {
        if (!sock.destroyed) sock.write(payload)
      }
    },
    pushWatchRaw(rawStr) {
      for (const sock of [...watchSockets]) {
        if (!sock.destroyed) sock.write(rawStr)
      }
    },
    closeWatchSockets() {
      for (const sock of [...watchSockets]) {
        try { sock.destroy() } catch {}
      }
      watchSockets.clear()
    },
    async close() {
      for (const sock of [...allSockets]) {
        try { sock.destroy() } catch {}
      }
      allSockets.clear()
      watchSockets.clear()
      await new Promise(resolve => server.close(() => resolve()))
    },
  }
}

export function spawnMcpClient({ env = {}, mcpServerPath = MCP_SERVER_PATH } = {}) {
  const mergedEnv = { ...process.env }
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v === null) {
      delete mergedEnv[k]
    } else {
      mergedEnv[k] = String(v)
    }
  }

  const child = spawn(process.execPath, [mcpServerPath], {
    stdio: ["pipe", "pipe", "pipe"],
    env: mergedEnv,
    windowsHide: true,
  })

  const messages = []
  const waiters = new Set()
  let stderr = ""
  let stdoutBuf = ""

  child.stderr.setEncoding("utf8")
  child.stderr.on("data", chunk => {
    stderr += chunk
  })

  child.stdout.setEncoding("utf8")
  child.stdout.on("data", chunk => {
    stdoutBuf += chunk
    let nl
    while ((nl = stdoutBuf.indexOf("\n")) !== -1) {
      const line = stdoutBuf.slice(0, nl).trim()
      stdoutBuf = stdoutBuf.slice(nl + 1)
      if (!line) continue
      let parsed
      try {
        parsed = JSON.parse(line)
      } catch {
        parsed = { __raw: line }
      }
      let matched = false
      for (const waiter of [...waiters]) {
        if (!waiter.filter || waiter.filter(parsed)) {
          waiters.delete(waiter)
          clearTimeout(waiter.timer)
          waiter.resolve(parsed)
          matched = true
          break
        }
      }
      if (!matched) {
        messages.push(parsed)
      }
    }
  })

  let reqSeq = 0

  function nextMessage({ timeoutMs = 4000, filter } = {}) {
    const idx = messages.findIndex(m => !filter || filter(m))
    if (idx !== -1) {
      const [found] = messages.splice(idx, 1)
      return Promise.resolve(found)
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        filter,
        resolve,
        timer: setTimeout(() => {
          waiters.delete(waiter)
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for MCP stdout message (stderr=${stderr.trim()})`))
        }, timeoutMs),
      }
      waiters.add(waiter)
    })
  }

  function send(obj) {
    child.stdin.write(JSON.stringify(obj) + "\n")
  }

  function sendRaw(data) {
    child.stdin.write(data)
  }

  function request(method, params, explicitId) {
    const id = explicitId !== undefined ? explicitId : ++reqSeq
    const responsePromise = nextMessage({
      filter: msg => msg && Object.prototype.hasOwnProperty.call(msg, "id") && msg.id === id,
    })
    const payload = { jsonrpc: "2.0", id, method }
    if (params !== undefined) payload.params = params
    send(payload)
    return responsePromise
  }

  async function close({ timeoutMs = 2000 } = {}) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return { code: child.exitCode, signal: child.signalCode, stderr }
    }
    const exitPromise = new Promise(resolve => {
      child.once("close", (code, signal) => resolve({ code, signal, stderr }))
    })
    try {
      child.stdin.end()
    } catch {}
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
    }, timeoutMs)
    try {
      return await exitPromise
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    child,
    messages,
    getStderr: () => stderr,
    send,
    sendRaw,
    nextMessage,
    request,
    close,
  }
}
