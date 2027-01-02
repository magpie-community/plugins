import { afterEach, describe, it } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { PLUGIN_VERSION } from "./helpers/test-utils.mjs"
import {
  closeAllHttpMcpSync,
  getHttpMcpStats,
  registerHttpMcpRoute,
} from "../lib/mcp-http.mjs"

function httpReq(url, { method = "POST", headers = {}, body = null } = {}) {
  const u = new URL(url)
  const payload = body === null
    ? null
    : (typeof body === "string" ? body : JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: {
        ...(payload !== null ? {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload, "utf8"),
        } : {}),
        ...headers,
      },
    }, res => {
      const chunks = []
      res.on("data", c => chunks.push(c))
      res.on("end", () => {
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          text: Buffer.concat(chunks).toString("utf8"),
        })
      })
    })
    req.on("error", reject)
    if (payload !== null) req.write(payload)
    req.end()
  })
}

function openSse(url, headers = {}) {
  const u = new URL(url)
  const events = []
  let closed = false
  let onEvent = null
  let req
  let resRef = null
  const connected = new Promise((resolve, reject) => {
    req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        ...headers,
      },
    }, res => {
      resRef = res
      let buf = ""
      res.setEncoding("utf8")
      res.on("data", chunk => {
        buf += chunk
        resolve()
        let idx
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          for (const line of block.split(/\r?\n/)) {
            if (!line.startsWith("data:")) continue
            const raw = line.slice(5).trim()
            if (!raw) continue
            try {
              const parsed = JSON.parse(raw)
              events.push(parsed)
              onEvent?.(parsed)
            } catch {}
          }
        }
      })
      res.on("end", () => {
        closed = true
      })
      res.on("close", () => {
        closed = true
      })
    })
    req.on("error", err => {
      closed = true
      reject(err)
    })
    req.end()
  })

  return {
    connected,
    events,
    isClosed: () => closed,
    waitForEvent(timeoutMs = 1500) {
      if (events.length > 0) return Promise.resolve(events.shift())
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          onEvent = null
          reject(new Error("Timed out waiting for SSE event"))
        }, timeoutMs)
        onEvent = evt => {
          clearTimeout(timer)
          onEvent = null
          const idx = events.indexOf(evt)
          if (idx >= 0) events.splice(idx, 1)
          resolve(evt)
        }
      })
    },
    close() {
      try { resRef?.destroy() } catch {}
      try { req?.destroy() } catch {}
    },
  }
}

describe("lib/mcp-http.mjs in-process Streamable HTTP MCP server", () => {
  afterEach(() => {
    closeAllHttpMcpSync()
  })

  it("enforces Bearer auth, 404/405/parse errors, and auto-closes server when last route closes", async () => {
    assert.equal(getHttpMcpStats().routes, 0)
    assert.equal(getHttpMcpStats().listening, false)

    const owner = {
      tools: [{ name: "Read", description: "Read file", inputSchema: { type: "object" } }],
      _acceptMcpCall: () => null,
    }
    const route = await registerHttpMcpRoute(owner)
    assert.equal(getHttpMcpStats().routes, 1)
    assert.equal(getHttpMcpStats().listening, true)
    assert.ok(route.url.startsWith(`http://127.0.0.1:${route.port}/mcp/`))

    const authHeaders = { Authorization: `Bearer ${route.token}` }

    // 404 on unknown route
    const r404 = await httpReq(`http://127.0.0.1:${route.port}/mcp/nonexistent`, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    })
    assert.equal(r404.status, 404)

    // 401 on missing / wrong token
    const r401Missing = await httpReq(route.url, {
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    })
    assert.equal(r401Missing.status, 401)
    const r401Wrong = await httpReq(route.url, {
      headers: { Authorization: "Bearer wrong-token" },
      body: { jsonrpc: "2.0", id: 1, method: "ping" },
    })
    assert.equal(r401Wrong.status, 401)

    // 405 on unsupported method
    const r405 = await httpReq(route.url, { method: "PUT", headers: authHeaders })
    assert.equal(r405.status, 405)

    // 400 parse error on invalid JSON
    const rParse = await httpReq(route.url, { headers: authHeaders, body: "{bad json" })
    assert.equal(rParse.status, 400)
    assert.equal(JSON.parse(rParse.text).error.code, -32700)

    // 400 invalid JSON-RPC request
    const rInvalid = await httpReq(route.url, { headers: authHeaders, body: { hello: "world" } })
    assert.equal(rInvalid.status, 400)
    assert.equal(JSON.parse(rInvalid.text).error.code, -32600)

    // initialize + ping + notifications/initialized + unknown method (-32601)
    const rInit = await httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } },
    })
    assert.equal(rInit.status, 200)
    assert.ok(rInit.headers["mcp-session-id"])
    const initJson = JSON.parse(rInit.text)
    assert.equal(initJson.result.capabilities.tools.listChanged, true)
    assert.deepEqual(initJson.result.serverInfo, { name: "magpie-google-ai-plan", version: PLUGIN_VERSION })

    const rNotif = await httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", method: "notifications/initialized" },
    })
    assert.equal(rNotif.status, 202)

    const rPing = await httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 2, method: "ping" },
    })
    assert.equal(rPing.status, 200)
    assert.deepEqual(JSON.parse(rPing.text).result, {})

    const rUnknown = await httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 3, method: "server/discover" },
    })
    assert.equal(rUnknown.status, 200)
    assert.equal(JSON.parse(rUnknown.text).error.code, -32601)

    route.close()
    assert.equal(getHttpMcpStats().routes, 0)
    assert.equal(getHttpMcpStats().listening, false)
  })

  it("handles tools/list, parallel tools/call, notifications/cancelled, disconnect cancel, SSE list_changed, and scoped DELETE", async () => {
    const calls = new Map()
    const cancelledCalls = []
    const owner = {
      tools: [{ name: "Read", description: "Read", inputSchema: { type: "object" } }],
      _acceptMcpCall(payload, { respond }) {
        let settled = false
        const handle = {
          settled: false,
          respond: result => {
            if (settled) return
            settled = true
            handle.settled = true
            respond(result)
          },
          cancel: () => {
            if (settled) return
            settled = true
            handle.settled = true
            cancelledCalls.push(payload.name)
          },
        }
        calls.set(payload.name, handle)
        return handle
      },
    }

    const route = await registerHttpMcpRoute(owner)
    const authHeaders = { Authorization: `Bearer ${route.token}` }

    // Open two SSE sessions to verify DELETE is scoped by mcp-session-id
    const sseA = openSse(route.url, { ...authHeaders, "mcp-session-id": "sess-a" })
    const sseB = openSse(route.url, { ...authHeaders, "mcp-session-id": "sess-b" })
    await Promise.all([sseA.connected, sseB.connected])

    // Initial tools/list
    const rList1 = await httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 10, method: "tools/list", params: {} },
    })
    assert.deepEqual(JSON.parse(rList1.text).result.tools.map(t => t.name), ["Read"])

    // Update tools -> notifyToolsChanged -> both SSE streams receive list_changed -> tools/list wakes waiter
    owner.tools = [
      { name: "Read", description: "Read", inputSchema: { type: "object" } },
      { name: "Grep", description: "Grep", inputSchema: { type: "object" } },
    ]
    const notifyDone = route.notifyToolsChanged({ waitMs: 1500 })
    const [evtA, evtB] = await Promise.all([sseA.waitForEvent(), sseB.waitForEvent()])
    assert.equal(evtA.method, "notifications/tools/list_changed")
    assert.equal(evtB.method, "notifications/tools/list_changed")

    const rList2 = await httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 11, method: "tools/list", params: {} },
    })
    assert.deepEqual(JSON.parse(rList2.text).result.tools.map(t => t.name), ["Read", "Grep"])
    assert.equal(await notifyDone, true)

    // Scoped DELETE closes only sess-a
    const rDel = await httpReq(route.url, {
      method: "DELETE",
      headers: { ...authHeaders, "mcp-session-id": "sess-a" },
    })
    assert.equal(rDel.status, 200)
    await new Promise(r => setTimeout(r, 25))
    assert.equal(sseA.isClosed(), true)
    assert.equal(sseB.isClosed(), false)

    // Parallel tools/call + duplicate id rejection + notifications/cancelled
    const pRead = httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "Read", arguments: { path: "x" } } },
    })
    const pGrep = httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "Grep", arguments: { pattern: "y" } } },
    })
    await new Promise(r => setTimeout(r, 25))
    assert.ok(calls.has("Read") && calls.has("Grep"))

    // Duplicate id rejected while in-flight
    const rDup = await httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "Dup", arguments: {} } },
    })
    assert.equal(JSON.parse(rDup.text).error.code, -32600)

    // Cancel id 21 via notifications/cancelled
    const rCancel = await httpReq(route.url, {
      headers: authHeaders,
      body: { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 21 } },
    })
    assert.equal(rCancel.status, 202)
    const grepResp = await pGrep
    assert.equal(JSON.parse(grepResp.text).error.code, -32800)
    assert.ok(cancelledCalls.includes("Grep"))

    // Resolve Read cleanly
    calls.get("Read").respond({ result: { content: [{ type: "text", text: "file-body" }] } })
    const readResp = await pRead
    assert.equal(JSON.parse(readResp.text).result.content[0].text, "file-body")

    // Premature disconnect cancels in-flight tool call via res.on("close")
    const u = new URL(route.url)
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "AbortedTool", arguments: {} },
    })
    const rawReq = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload, "utf8"),
      },
    })
    rawReq.on("error", () => {})
    rawReq.write(payload)
    rawReq.end()
    await new Promise(r => setTimeout(r, 30))
    assert.ok(calls.has("AbortedTool"))
    rawReq.destroy()
    await new Promise(r => setTimeout(r, 40))
    assert.ok(cancelledCalls.includes("AbortedTool"))

    sseA.close()
    sseB.close()
    closeAllHttpMcpSync()
    assert.equal(getHttpMcpStats().routes, 0)
    assert.equal(getHttpMcpStats().listening, false)
  })
})
