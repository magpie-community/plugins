import { readEndpointRecord, validateLoopbackHttpUrl } from "./endpoint.mjs"

export const MCP_TIMEOUT_MS = 4000

export function sanitizeSecret(text, secret) {
  const s = String(text ?? "")
  if (!secret) return s
  return s.split(secret).join("[REDACTED]")
}

function combinedSignal(callerSignal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs)
  if (!callerSignal) return timeout
  if (typeof AbortSignal.any === "function") return AbortSignal.any([callerSignal, timeout])
  return callerSignal
}

function unwrapToolResult(result, secret) {
  if (!result || typeof result !== "object") {
    throw Object.assign(new Error("InferYard Studio MCP returned an empty tool result."), {
      code: "mcp_invalid_response",
    })
  }
  const textPart = Array.isArray(result.content)
    ? result.content.find((item) => item?.type === "text" && typeof item.text === "string")?.text
    : undefined
  if (result.isError) {
    let message = "InferYard Studio MCP tool call failed."
    let toolCode = "mcp_tool_error"
    if (textPart) {
      try {
        const parsed = JSON.parse(textPart)
        if (typeof parsed?.message === "string" && parsed.message.trim()) {
          message = parsed.message.trim()
        } else {
          message = textPart.trim()
        }
        if (typeof parsed?.code === "string" && parsed.code.trim()) {
          toolCode = parsed.code.trim()
        }
      } catch {
        message = textPart.trim() || message
      }
    }
    throw Object.assign(new Error(sanitizeSecret(message, secret)), { code: toolCode })
  }
  if (result.structuredContent && typeof result.structuredContent === "object" && !Array.isArray(result.structuredContent)) {
    return result.structuredContent
  }
  if (typeof textPart === "string" && textPart.trim()) {
    try {
      const parsed = JSON.parse(textPart)
      if (parsed && typeof parsed === "object") return parsed
    } catch {
      throw Object.assign(new Error("InferYard Studio MCP tool returned non-JSON text."), {
        code: "mcp_invalid_response",
      })
    }
  }
  throw Object.assign(new Error("InferYard Studio MCP tool returned no structured payload."), {
    code: "mcp_invalid_response",
  })
}

export async function sendJsonRpc(
  endpoint,
  payload,
  { fetchImpl = globalThis.fetch, signal, timeoutMs = MCP_TIMEOUT_MS } = {},
) {
  const validated = validateLoopbackHttpUrl(endpoint?.url, { allowWildcard: false })
  const token = typeof endpoint?.token === "string" ? endpoint.token.trim() : ""
  if (!token) {
    throw Object.assign(new Error("InferYard Studio MCP endpoint is missing its bearer token."), {
      code: "invalid_endpoint",
    })
  }
  let response
  try {
    response = await fetchImpl(validated.href, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: combinedSignal(signal, timeoutMs),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    const isTimeout = error?.name === "TimeoutError" || error?.code === "ABORT_ERR"
    const detail = isTimeout ? "request timed out" : sanitizeSecret(error?.cause?.code || error?.message || "connection failed", token)
    throw Object.assign(
      new Error(`Cannot reach InferYard Studio MCP (${detail}). Ensure InferYard Studio v0.0.55+ is running.`),
      { code: isTimeout ? "mcp_timeout" : "studio_unreachable" },
    )
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {})
    const msg =
      response.status === 401
        ? "InferYard Studio MCP rejected the local bearer token (HTTP 401). Studio may have restarted."
        : `InferYard Studio MCP returned HTTP ${response.status}.`
    throw Object.assign(new Error(msg), { code: "mcp_http_error", status: response.status })
  }
  let data
  try {
    data = await response.json()
  } catch {
    throw Object.assign(new Error("InferYard Studio MCP returned malformed JSON."), {
      code: "mcp_invalid_response",
    })
  }
  if (!data || typeof data !== "object" || data.jsonrpc !== "2.0") {
    throw Object.assign(new Error("InferYard Studio MCP returned an invalid JSON-RPC 2.0 envelope."), {
      code: "mcp_invalid_response",
    })
  }
  if (data.error) {
    const errMsg = sanitizeSecret(data.error.message || "JSON-RPC error", token)
    throw Object.assign(new Error(`InferYard Studio MCP error: ${errMsg}`), {
      code: "mcp_rpc_error",
      rpcCode: data.error.code,
    })
  }
  return data.result
}

export function createMcpClient({
  explicitPath = "",
  fetchImpl = globalThis.fetch,
  env = process.env,
  platform = process.platform,
  homeDir,
  timeoutMs = MCP_TIMEOUT_MS,
} = {}) {
  let reqCounter = 0
  const readOptions = homeDir === undefined ? { env, platform } : { env, platform, homeDir }

  async function withFreshEndpoint(fn) {
    const endpoint = readEndpointRecord(explicitPath, readOptions)
    try {
      return await fn(endpoint)
    } catch (error) {
      // If Studio restarted and rotated its local token mid-flight, re-read mcp-endpoint.json once.
      if (error?.status === 401 || error?.code === "studio_unreachable") {
        let refreshed
        try {
          refreshed = readEndpointRecord(explicitPath, readOptions)
        } catch {
          throw error
        }
        if (refreshed.url !== endpoint.url || refreshed.token !== endpoint.token) {
          return await fn(refreshed)
        }
      }
      throw error
    }
  }

  return {
    async ping(signal) {
      return withFreshEndpoint(async (endpoint) => {
        reqCounter += 1
        await sendJsonRpc(
          endpoint,
          { jsonrpc: "2.0", id: `ping-${reqCounter}`, method: "ping" },
          { fetchImpl, signal, timeoutMs },
        )
        return {
          ok: true,
          endpoint: {
            path: endpoint.path,
            url: endpoint.url,
            version: endpoint.version,
          },
        }
      })
    },

    async callTool(name, args = {}, signal) {
      return withFreshEndpoint(async (endpoint) => {
        reqCounter += 1
        const result = await sendJsonRpc(
          endpoint,
          {
            jsonrpc: "2.0",
            id: `tool-${reqCounter}`,
            method: "tools/call",
            params: { name, arguments: args },
          },
          { fetchImpl, signal, timeoutMs },
        )
        return unwrapToolResult(result, endpoint.token)
      })
    },
  }
}
