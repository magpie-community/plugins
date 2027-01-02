import { describe, it } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import {
  PLUGIN_VERSION,
  readJsonl,
  spawnMcpClient,
  startMockControlServer,
  waitFor,
  withTempDir,
} from "./helpers/test-utils.mjs"

describe("mcp-server.mjs stdio MCP bridge", () => {
  it("handles initialize protocol negotiation, ping, notifications, and unknown methods", { timeout: 30_000 }, async () => {
    const control = await startMockControlServer({
      tools: [{ name: "Read", description: "Read file", inputSchema: { type: "object", properties: {} } }],
    })
    const client = spawnMcpClient({
      env: {
        OPENCODE_BRIDGE_CONTROL_PORT: control.port,
        OPENCODE_BRIDGE_TOKEN: control.token,
      },
    })

    try {
      const initCustom = await client.request("initialize", { protocolVersion: "2024-11-05" }, 1)
      assert.deepEqual(initCustom.result, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "magpie-google-ai-plan", version: PLUGIN_VERSION },
      })

      const initDefault = await client.request("initialize", { protocolVersion: 999 }, "init-2")
      assert.equal(initDefault.result.protocolVersion, "2025-11-25")

      const initNoParams = await client.request("initialize", undefined, 0)
      assert.equal(initNoParams.id, 0)
      assert.equal(initNoParams.result.protocolVersion, "2025-11-25")

      // Notification initialize & ping (no id) must not emit responses
      client.send({ jsonrpc: "2.0", method: "initialize" })
      client.send({ jsonrpc: "2.0", method: "ping" })
      client.send({ jsonrpc: "2.0", method: "unknown/notification" })

      const pingRes = await client.request("ping", {}, null)
      assert.equal(pingRes.id, null)
      assert.deepEqual(pingRes.result, {})

      const discoverRes = await client.request("server/discover", {}, -7)
      assert.equal(discoverRes.id, -7)
      assert.equal(discoverRes.error.code, -32601)
      assert.match(discoverRes.error.message, /Method not found/)

      const unknownRes = await client.request("custom/unknown", {}, "u-1")
      assert.equal(unknownRes.error.code, -32601)
      assert.match(unknownRes.error.message, /Method not found/)
    } finally {
      await client.close()
      await control.close()
    }
  })

  it("handles CRLF, blank lines, parse errors, invalid JSON-RPC envelopes, and >16 MiB frame recovery", { timeout: 30_000 }, async () => {
    const client = spawnMcpClient({
      env: {
        OPENCODE_BRIDGE_CONTROL_PORT: null,
        OPENCODE_BRIDGE_TOKEN: null,
      },
    })

    try {
      // Blank and whitespace lines with CRLF should be ignored
      client.sendRaw("\r\n   \r\n\t\n")

      // Malformed JSON -> -32700 Parse error
      client.sendRaw("{broken json\r\n")
      const parseErr = await client.nextMessage()
      assert.equal(parseErr.id, null)
      assert.equal(parseErr.error.code, -32700)

      // Invalid envelopes -> -32600 Invalid Request
      const invalidPayloads = [
        "[]",
        "\"hello\"",
        JSON.stringify({ jsonrpc: "1.0", id: 1, method: "ping" }),
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: 123 }),
        JSON.stringify({ jsonrpc: "2.0", id: true, method: "ping" }),
        JSON.stringify({ jsonrpc: "2.0", id: { nested: 1 }, method: "ping" }),
        JSON.stringify({ jsonrpc: "2.0", id: [1], method: "ping" }),
      ]
      for (const raw of invalidPayloads) {
        client.sendRaw(raw + "\r\n")
        const errMsg = await client.nextMessage()
        assert.equal(errMsg.id, null)
        assert.equal(errMsg.error.code, -32600)
      }

      // Oversized >16 MiB frame sent in multiple chunks without newline, then terminated
      const nineMiB = Buffer.alloc(9 * 1024 * 1024, 0x61)
      client.sendRaw(nineMiB)
      client.sendRaw(nineMiB)
      const sizeErr = await client.nextMessage({ timeoutMs: 8000 })
      assert.equal(sizeErr.id, null)
      assert.equal(sizeErr.error.code, -32600)
      assert.match(sizeErr.error.message, /exceeds 16 MiB/)

      // Finish the discarded oversized line and verify subsequent valid frame succeeds on same chunk
      client.sendRaw("trailing_discarded_bytes\n" + JSON.stringify({ jsonrpc: "2.0", id: "recovered", method: "ping" }) + "\n")
      const recovered = await client.nextMessage()
      assert.equal(recovered.id, "recovered")
      assert.deepEqual(recovered.result, {})
    } finally {
      await client.close()
    }
  })

  it("returns configuration errors when control port or token env vars are missing or invalid", { timeout: 30_000 }, async () => {
    const client = spawnMcpClient({
      env: {
        OPENCODE_BRIDGE_CONTROL_PORT: "99999",
        OPENCODE_BRIDGE_TOKEN: "",
      },
    })

    try {
      client.send({ jsonrpc: "2.0", method: "notifications/initialized" })
      client.send({ jsonrpc: "2.0", method: "tools/list" }) // notification without id
      client.send({ jsonrpc: "2.0", method: "tools/call", params: { name: "Read" } }) // notification without id

      const listRes = await client.request("tools/list", {}, "list-unconf")
      assert.equal(listRes.error.code, -32603)
      assert.match(listRes.error.message, /not configured/)

      const callRes = await client.request("tools/call", { name: "Read", arguments: {} }, "call-unconf")
      assert.equal(callRes.error.code, -32603)
      assert.match(callRes.error.message, /not configured/)
    } finally {
      await client.close()
    }
  })

  it("streams notifications/tools/list_changed over watch socket, recovers after watch disconnect/overflow, and writes JSONL traces", { timeout: 30_000 }, async () => {
    await withTempDir("mcp-trace-", async dir => {
      const tracePath = path.join(dir, "mcp-trace.jsonl")
      const control = await startMockControlServer({
        tools: [
          { name: "Read", description: "Read file", inputSchema: { type: "object", properties: {} } },
          { name: "Edit", description: "Edit file", inputSchema: { type: "object", properties: {} } },
        ],
      })

      const client = spawnMcpClient({
        env: {
          OPENCODE_BRIDGE_CONTROL_PORT: control.port,
          OPENCODE_BRIDGE_TOKEN: control.token,
          OPENCODE_BRIDGE_MCP_TRACE: tracePath,
        },
      })

      try {
        await client.request("initialize", { protocolVersion: "2025-11-25" }, 1)
        client.send({ jsonrpc: "2.0", method: "notifications/initialized" })

        await waitFor(() => control.watchSockets.size === 1, { label: "initial watch socket" })

        // Ignore malformed / unrelated watch lines, then emit tools_changed
        control.pushWatchRaw("not-json\n\n" + JSON.stringify({ event: "noop" }) + "\n")
        control.pushToolsChanged()

        const changed1 = await client.nextMessage({
          filter: m => m.method === "notifications/tools/list_changed",
        })
        assert.equal(changed1.method, "notifications/tools/list_changed")

        const list1 = await client.request("tools/list", {}, 2)
        assert.equal(list1.result.tools.length, 2)

        // Overflow watch socket buffer (>16 MiB without newline) -> mcp-server destroys watchSocket cleanly
        const huge = "x".repeat(16 * 1024 * 1024 + 64)
        control.pushWatchRaw(huge)
        await waitFor(() => control.watchSockets.size === 0, { label: "watch socket closed after overflow" })

        // Calling tools/list must re-establish watchSocket automatically
        control.setTools([{ name: "Bash", description: "Shell", inputSchema: { type: "object", properties: {} } }])
        const list2 = await client.request("tools/list", {}, 3)
        assert.deepEqual(list2.result.tools.map(t => t.name), ["Bash"])
        await waitFor(() => control.watchSockets.size === 1, { label: "reconnected watch socket" })

        control.pushToolsChanged()
        const changed2 = await client.nextMessage({
          filter: m => m.method === "notifications/tools/list_changed",
        })
        assert.equal(changed2.method, "notifications/tools/list_changed")

        // Verify JSONL trace records summarized tools/list output to tool names
        const traces = readJsonl(tracePath)
        assert.equal(traces.length >= 6, true)
        const listOut = traces.find(t => t.direction === "out" && t.message?.id === 2)
        assert.deepEqual(listOut.message.result, { tools: ["Read", "Edit"] })
      } finally {
        await client.close()
        await control.close()
      }
    })
  })

  it("validates tools/call params, forwards _meta, rejects duplicate in-flight IDs, and honors notifications/cancelled", { timeout: 30_000 }, async () => {
    let releaseSlowCall = null
    let slowCallArrived = false
    let releaseDupCall = null
    let dupCallArrived = false

    const control = await startMockControlServer({
      onCall: async msg => {
        if (msg.name === "SlowCancel") {
          slowCallArrived = true
          await new Promise(resolve => { releaseSlowCall = resolve })
          return { result: { content: [{ type: "text", text: "late" }], isError: false } }
        }
        if (msg.name === "HoldDup") {
          dupCallArrived = true
          await new Promise(resolve => { releaseDupCall = resolve })
          return { result: { content: [{ type: "text", text: "first-dup-ok" }], isError: false } }
        }
        return {
          result: {
            content: [{ type: "text", text: `meta=${JSON.stringify(msg.meta)} args=${JSON.stringify(msg.arguments)}` }],
            isError: false,
          },
        }
      },
    })

    const client = spawnMcpClient({
      env: {
        OPENCODE_BRIDGE_CONTROL_PORT: control.port,
        OPENCODE_BRIDGE_TOKEN: control.token,
      },
    })

    try {
      // Invalid params cases
      for (const [idx, badParams] of [
        undefined,
        {},
        { name: "" },
        { name: 42 },
        { name: "Read", arguments: "not-object" },
        { name: "Read", arguments: [1, 2] },
      ].entries()) {
        const res = await client.request("tools/call", badParams, `bad-${idx}`)
        assert.equal(res.error.code, -32602)
      }

      // Valid call without arguments and with _meta
      const okCall = await client.request(
        "tools/call",
        { name: "FastTool", _meta: { progressToken: "tok-9" } },
        "fast-1",
      )
      assert.equal(okCall.result.isError, false)
      assert.match(okCall.result.content[0].text, /"progressToken":"tok-9"/)
      assert.match(okCall.result.content[0].text, /args=\{\}/)

      // Duplicate in-flight ID rejection
      const firstPromise = client.request("tools/call", { name: "HoldDup", arguments: { a: 1 } }, "dup-id")
      await waitFor(() => dupCallArrived, { label: "HoldDup in flight" })

      // Send duplicate ID while first is still pending
      client.send({
        jsonrpc: "2.0",
        id: "dup-id",
        method: "tools/call",
        params: { name: "FastTool", arguments: {} },
      })
      const firstSettled = await firstPromise
      // The immediate rejection shares id "dup-id", so firstPromise receives the -32600 error,
      // and when we release HoldDup, the original call finishes next with id "dup-id"
      assert.equal(firstSettled.error.code, -32600)
      assert.match(firstSettled.error.message, /Duplicate request id/)
      releaseDupCall()
      const originalFinished = await client.nextMessage({ filter: m => m.id === "dup-id" })
      assert.equal(originalFinished.result.content[0].text, "first-dup-ok")

      // Cancellation via notifications/cancelled
      client.send({
        jsonrpc: "2.0",
        id: "cancel-me",
        method: "tools/call",
        params: { name: "SlowCancel", arguments: {} },
      })
      await waitFor(() => slowCallArrived, { label: "SlowCancel in flight" })

      // No-op cancel variants (missing requestId, unknown requestId)
      client.send({ jsonrpc: "2.0", method: "notifications/cancelled" })
      client.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "non-existent" } })

      // Cancel actual in-flight request; ping on the same stdin pipe guarantees FIFO processing before releasing mock handler
      client.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "cancel-me" } })
      const afterCancel = await client.request("ping", {}, "after-cancel")
      assert.deepEqual(afterCancel.result, {})
      releaseSlowCall?.()
      await new Promise(r => setTimeout(r, 30))
      assert.equal(client.messages.some(m => m.id === "cancel-me"), false)
    } finally {
      releaseSlowCall?.()
      releaseDupCall?.()
      await client.close()
      await control.close()
    }
  })

  it("propagates structured control errors and handles malformed, oversized, premature-close, and refused TCP control responses", { timeout: 30_000 }, async () => {
    let mode = "structured_error"
    const control = await startMockControlServer({
      onCall: async (_msg, socket) => {
        if (mode === "structured_error") {
          return { error: { code: -32099, message: "Custom tool failure", data: { retryable: false } } }
        }
        if (mode === "non_numeric_code") {
          return { error: { code: "BAD", message: "" } }
        }
        if (mode === "ok_false") {
          return { ok: false, error: "Token mismatch" }
        }
        if (mode === "malformed_json") {
          socket.end("{corrupt_control_json\n")
          return false
        }
        if (mode === "premature_close") {
          socket.end("{\"partial\":true")
          return false
        }
        if (mode === "oversized_control") {
          socket.write("z".repeat(16 * 1024 * 1024 + 32))
          return false
        }
        return undefined
      },
    })

    const client = spawnMcpClient({
      env: {
        OPENCODE_BRIDGE_CONTROL_PORT: control.port,
        OPENCODE_BRIDGE_TOKEN: control.token,
      },
    })

    try {
      const r1 = await client.request("tools/call", { name: "T" }, "e1")
      assert.equal(r1.error.code, -32099)
      assert.equal(r1.error.message, "Custom tool failure")
      assert.deepEqual(r1.error.data, { retryable: false })

      mode = "non_numeric_code"
      const r2 = await client.request("tools/call", { name: "T" }, "e2")
      assert.equal(r2.error.code, -32603)
      assert.equal(r2.error.message, "Bridge control channel failure")

      mode = "ok_false"
      const r3 = await client.request("tools/call", { name: "T" }, "e3")
      assert.equal(r3.error.code, -32603)
      assert.equal(r3.error.message, "Bridge control channel failure")

      for (const [idx, badMode] of ["malformed_json", "premature_close", "oversized_control"].entries()) {
        mode = badMode
        const r = await client.request("tools/call", { name: "T" }, `bad-ctrl-${idx}`)
        assert.equal(r.error.code, -32603)
        assert.equal(r.error.message, "Bridge control channel failure")
      }

      // Close control server completely to verify ECONNREFUSED handling
      await control.close()
      const refused = await client.request("tools/list", {}, "refused-1")
      assert.equal(refused.error.code, -32603)
      assert.equal(refused.error.message, "Bridge control channel failure")
    } finally {
      await client.close()
      await control.close().catch(() => {})
    }
  })
})
