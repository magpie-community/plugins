import fs from "node:fs"
import net from "node:net"

const PROTOCOL_VERSION = "2025-11-25"
const SERVER_INFO = { name: "magpie-google-ai-plan", version: "0.1.0" }
const CAPABILITIES = { tools: { listChanged: true } }
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024
const CONTROL_PORT = Number(process.env.OPENCODE_BRIDGE_CONTROL_PORT)
const CONTROL_TOKEN = process.env.OPENCODE_BRIDGE_TOKEN
const CONTROL_CONFIGURED = Number.isInteger(CONTROL_PORT)
  && CONTROL_PORT >= 1
  && CONTROL_PORT <= 65535
  && typeof CONTROL_TOKEN === "string"
  && CONTROL_TOKEN.length > 0

const activeControls = new Set()
const pendingCalls = new Map()
let inputChunks = []
let inputLength = 0
let discardingInput = false
let inputClosed = false

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isValidId(value) {
  return value === null
    || typeof value === "string"
    || (typeof value === "number" && Number.isFinite(value))
}

function internalError(message = "Internal error") {
  return { code: -32603, message }
}

function closeAllControls() {
  for (const request of [...activeControls]) request.cancel()
}

let watchSocket = null
let watchMux = false
let muxSeq = 1
const muxPending = new Map()

function closeInput() {
  if (inputClosed) return
  inputClosed = true
  inputChunks = []
  inputLength = 0
  watchMux = false
  closeAllControls()
  watchSocket?.destroy()
}

function handleStdoutError(error) {
  closeInput()
  process.exit(error?.code === "EPIPE" ? 0 : 1)
}

const TRACE_PATH = process.env.OPENCODE_BRIDGE_MCP_TRACE
function trace(direction, message) {
  if (!TRACE_PATH) return
  try {
    const summary = message?.method === "tools/list" || message?.result?.tools
      ? { ...message, result: message.result?.tools ? { tools: message.result.tools.map(tool => tool.name) } : message.result }
      : message
    fs.appendFileSync(TRACE_PATH, JSON.stringify({ at: Date.now(), pid: process.pid, direction, message: summary }) + "\n", { mode: 0o600 })
  } catch {}
}

function send(message) {
  if (inputClosed) return
  trace("out", message)
  try {
    process.stdout.write(JSON.stringify(message) + "\n")
  } catch (error) {
    handleStdoutError(error)
  }
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result })
}

function sendError(id, error) {
  send({ jsonrpc: "2.0", id, error })
}

function configurationError() {
  return internalError("Bridge control channel is not configured")
}

function parseControlResponse(response, failure) {
  if (!isObject(response)) return failure()
  if (Object.hasOwn(response, "error")) {
    const error = response.error
    if (!isObject(error) || typeof error.code !== "number" || typeof error.message !== "string") {
      return failure()
    }
    return { error }
  }
  if (!Object.hasOwn(response, "result")) return failure()
  return { result: response.result }
}

function controlRequest(payload) {
  const failure = () => ({ error: internalError("Bridge control channel failure") })
  const request = {
    socket: null,
    cancelled: false,
    settled: false,
    cancel: () => {},
    finish: null,
    promise: null,
  }

  if (watchSocket && watchMux && !watchSocket.destroyed) {
    const muxId = muxSeq++
    const sock = watchSocket
    request.promise = new Promise(resolve => {
      const finish = outcome => {
        if (request.settled) return
        request.settled = true
        muxPending.delete(muxId)
        activeControls.delete(request)
        resolve(outcome)
      }
      request.finish = finish
      request.cancel = () => {
        if (request.settled) return
        request.cancelled = true
        if (!sock.destroyed && sock.writable) {
          try {
            sock.write(JSON.stringify({ kind: "cancel", id: muxId }) + "\n")
          } catch {}
        }
        finish(failure())
      }

      muxPending.set(muxId, request)
      activeControls.add(request)
      try {
        sock.write(JSON.stringify({ ...payload, id: muxId }) + "\n")
      } catch {
        finish(failure())
      }
    })
    return request
  }

  request.promise = new Promise(resolve => {
    const finish = outcome => {
      if (request.settled) return
      request.settled = true
      activeControls.delete(request)
      request.socket?.destroy()
      resolve(outcome)
    }

    request.cancel = () => {
      if (request.settled) return
      request.cancelled = true
      finish(failure())
    }

    activeControls.add(request)

    let socket
    try {
      socket = net.createConnection({ host: "127.0.0.1", port: CONTROL_PORT })
      socket.setNoDelay(true)
    } catch {
      finish(failure())
      return
    }

    request.socket = socket
    socket.setEncoding("utf8")
    let buffer = ""

    socket.on("connect", () => {
      try {
        socket.write(JSON.stringify(payload) + "\n")
      } catch {
        finish(failure())
      }
    })

    socket.on("data", chunk => {
      if (request.settled) return
      buffer += chunk
      if (buffer.length > MAX_MESSAGE_BYTES) {
        finish(failure())
        return
      }
      const newline = buffer.indexOf("\n")
      if (newline < 0) return
      let line = buffer.slice(0, newline)
      if (line.endsWith("\r")) line = line.slice(0, -1)

      let response
      try {
        response = JSON.parse(line)
      } catch {
        finish(failure())
        return
      }

      finish(parseControlResponse(response, failure))
    })

    socket.on("error", () => finish(failure()))
    socket.on("close", () => finish(failure()))
  })

  return request
}

function startWatch() {
  if (!CONTROL_CONFIGURED || watchSocket || inputClosed) return
  let socket
  try {
    socket = net.createConnection({ host: "127.0.0.1", port: CONTROL_PORT })
    socket.setNoDelay(true)
  } catch {
    return
  }
  watchSocket = socket
  watchMux = false
  socket.setEncoding("utf8")
  let buffer = ""
  const failure = () => ({ error: internalError("Bridge control channel failure") })
  socket.on("connect", () => {
    try {
      socket.write(JSON.stringify({ token: CONTROL_TOKEN, kind: "watch", mux: true }) + "\n")
    } catch {}
  })
  socket.on("data", chunk => {
    buffer += chunk
    if (buffer.length > MAX_MESSAGE_BYTES) {
      socket.destroy()
      return
    }
    let newline
    while ((newline = buffer.indexOf("\n")) >= 0) {
      let line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (line.endsWith("\r")) line = line.slice(0, -1)
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      if (!isObject(event)) continue
      if (event.event === "hello" && event.mux === true) {
        if (watchSocket === socket) watchMux = true
        continue
      }
      if (event.event === "tools_changed") {
        send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })
        continue
      }
      if (Object.hasOwn(event, "id") && muxPending.has(event.id)) {
        const pending = muxPending.get(event.id)
        muxPending.delete(event.id)
        pending.finish(parseControlResponse(event, failure))
      }
    }
  })
  socket.on("error", () => {})
  socket.on("close", () => {
    if (watchSocket === socket) {
      watchSocket = null
      watchMux = false
    }
    for (const pending of [...muxPending.values()]) {
      pending.finish(failure())
    }
    muxPending.clear()
  })
}

function cancelCall(params) {
  if (!isObject(params) || !Object.hasOwn(params, "requestId")) return
  const request = pendingCalls.get(params.requestId)
  if (!request) return
  pendingCalls.delete(params.requestId)
  request.cancel()
}

async function listTools(message, hasId) {
  if (!CONTROL_CONFIGURED) {
    if (hasId) sendError(message.id, configurationError())
    return
  }

  const request = controlRequest({ token: CONTROL_TOKEN, kind: "list" })
  const outcome = await request.promise
  if (inputClosed || !hasId) return
  if (outcome.error) sendError(message.id, outcome.error)
  else sendResult(message.id, outcome.result)
  if (watchSocket && watchMux && !watchSocket.destroyed && watchSocket.writable) {
    try {
      watchSocket.write('{"kind":"list_done"}\n')
    } catch {}
  }
}

async function callTool(message, hasId) {
  const params = message.params
  if (!isObject(params)
    || typeof params.name !== "string"
    || params.name.length === 0
    || (params.arguments !== undefined && !isObject(params.arguments))) {
    if (hasId) sendError(message.id, { code: -32602, message: "Invalid params" })
    return
  }

  if (!CONTROL_CONFIGURED) {
    if (hasId) sendError(message.id, configurationError())
    return
  }

  if (hasId && pendingCalls.has(message.id)) {
    sendError(message.id, { code: -32600, message: "Duplicate request id" })
    return
  }

  const request = controlRequest({
    token: CONTROL_TOKEN,
    kind: "call",
    name: params.name,
    arguments: params.arguments === undefined ? {} : params.arguments,
    meta: params._meta || {},
  })
  if (hasId) pendingCalls.set(message.id, request)

  try {
    const outcome = await request.promise
    if (inputClosed || request.cancelled || !hasId) return
    if (outcome.error) sendError(message.id, outcome.error)
    else sendResult(message.id, outcome.result)
  } finally {
    if (hasId && pendingCalls.get(message.id) === request) pendingCalls.delete(message.id)
  }
}

async function handleMessage(message) {
  const hasId = Object.hasOwn(message, "id")

  switch (message.method) {
    case "server/discover":
      if (hasId) sendError(message.id, { code: -32601, message: "Method not found" })
      return
    case "initialize": {
      if (!hasId) return
      const requestedVersion = isObject(message.params) && typeof message.params.protocolVersion === "string"
        ? message.params.protocolVersion
        : PROTOCOL_VERSION
      sendResult(message.id, {
        protocolVersion: requestedVersion,
        capabilities: CAPABILITIES,
        serverInfo: SERVER_INFO,
      })
      return
    }
    case "notifications/initialized":
      startWatch()
      return
    case "notifications/cancelled":
      cancelCall(message.params)
      return
    case "ping":
      if (hasId) sendResult(message.id, {})
      return
    case "tools/list":
      startWatch()
      await listTools(message, hasId)
      return
    case "tools/call":
      await callTool(message, hasId)
      return
    default:
      if (hasId) sendError(message.id, { code: -32601, message: "Method not found" })
  }
}

function dispatch(message) {
  handleMessage(message).catch(() => {
    if (Object.hasOwn(message, "id")) sendError(message.id, internalError())
  })
}

function handleLine(line) {
  if (line.length > 0 && line[line.length - 1] === 13) line = line.subarray(0, -1)
  if (line.length === 0) return

  const text = line.toString("utf8")
  if (text.trim().length === 0) return

  let message
  try {
    message = JSON.parse(text)
  } catch {
    sendError(null, { code: -32700, message: "Parse error" })
    return
  }

  if (!isObject(message)
    || message.jsonrpc !== "2.0"
    || typeof message.method !== "string"
    || (Object.hasOwn(message, "id") && !isValidId(message.id))) {
    sendError(null, { code: -32600, message: "Invalid Request" })
    return
  }

  trace("in", message)
  dispatch(message)
}

function handleInput(chunk) {
  let start = 0

  while (start < chunk.length) {
    const newline = chunk.indexOf(10, start)
    const end = newline < 0 ? chunk.length : newline

    if (!discardingInput && end > start) {
      const piece = chunk.subarray(start, end)
      if (inputLength + piece.length > MAX_MESSAGE_BYTES) {
        inputChunks = []
        inputLength = 0
        discardingInput = true
        sendError(null, { code: -32600, message: "Invalid Request: message exceeds 16 MiB" })
      } else {
        inputChunks.push(piece)
        inputLength += piece.length
      }
    }

    if (newline < 0) return

    if (!discardingInput) {
      const line = inputChunks.length === 1
        ? inputChunks[0]
        : Buffer.concat(inputChunks, inputLength)
      inputChunks = []
      inputLength = 0
      handleLine(line)
    } else {
      discardingInput = false
    }

    start = newline + 1
  }
}

process.stdin.on("data", handleInput)
process.stdin.on("end", closeInput)
process.stdin.on("close", closeInput)
process.stdin.on("error", closeInput)
process.stdout.on("error", handleStdoutError)
