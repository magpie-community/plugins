import { CURRENT_MODEL, PROVIDER_ID, SDK_NPM, VIRTUAL_BASE_URL, buildCatalog, discoverCatalog } from "./catalog.mjs"
import { resolveEndpointPath, validateLoopbackHttpUrl } from "./endpoint.mjs"
import { MCP_TIMEOUT_MS, createMcpClient } from "./mcp.mjs"

const PLACEHOLDER_API_KEY = "inferyard-local"
const CUSTOM_KEY_PREFIX = "custom:"

function explicitPathFromAuth(auth) {
  const metaPath = typeof auth?.metadata?.endpointPath === "string" ? auth.metadata.endpointPath.trim() : ""
  if (metaPath) return metaPath
  const directPath = typeof auth?.endpointPath === "string" ? auth.endpointPath.trim() : ""
  if (directPath) return directPath
  const key = typeof auth?.key === "string" ? auth.key.trim() : ""
  if (key.startsWith(CUSTOM_KEY_PREFIX)) {
    return key.slice(CUSTOM_KEY_PREFIX.length).trim()
  }
  return ""
}

function isAuthorized(auth) {
  return Boolean(auth && typeof auth === "object" && (auth.type === "api" || auth.type === "oauth"))
}

function openaiErrorResponse(status, message, { type = "server_error", code = "service_unavailable" } = {}) {
  return new Response(
    JSON.stringify({
      error: {
        message,
        type,
        param: null,
        code,
      },
    }),
    {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    },
  )
}

function extractSubpath(rawUrl) {
  const url = new URL(rawUrl)
  const pathname = url.pathname || "/"
  let subpath = pathname
  if (pathname === "/v1" || pathname === "/v1/") {
    subpath = ""
  } else if (pathname.startsWith("/v1/")) {
    subpath = pathname.slice(3)
  } else {
    const idx = pathname.lastIndexOf("/v1/")
    if (idx !== -1) subpath = pathname.slice(idx + 3)
  }
  return { subpath, search: url.search || "" }
}

async function readBodyText(input, init) {
  if (init?.body !== undefined && init?.body !== null) {
    if (typeof init.body === "string") return init.body
    if (init.body instanceof Uint8Array || init.body instanceof ArrayBuffer) {
      return new TextDecoder().decode(init.body)
    }
    return await new Response(init.body).text()
  }
  if (input instanceof Request) {
    if (input.method === "GET" || input.method === "HEAD") return ""
    return await input.clone().text()
  }
  return ""
}

function buildUpstreamHeaders(input, init) {
  const headers = new Headers(input instanceof Request ? input.headers : undefined)
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value))
  }
  // Never forward placeholder provider keys, host headers, browser origins, or Magpie internals.
  for (const key of ["authorization", "x-api-key", "host", "content-length", "origin"]) {
    headers.delete(key)
  }
  for (const key of [...headers.keys()]) {
    if (key.startsWith("x-magpie-")) headers.delete(key)
  }
  headers.set("content-type", "application/json")
  return headers
}

function formatConnectError(error) {
  const msg = typeof error?.message === "string" && error.message.trim() ? error.message.trim() : "Failed to connect to InferYard Studio."
  return msg
}

export function createPlugin({
  fetchImpl = globalThis.fetch,
  env,
  platform,
  homeDir,
  timeoutMs = MCP_TIMEOUT_MS,
} = {}) {
  const routeCache = new Map()

  const envOptions = () => ({
    env: env ?? process.env,
    platform: platform ?? process.platform,
    ...(homeDir !== undefined ? { homeDir } : {}),
  })

  const makeClient = (explicitPath = "") =>
    createMcpClient({
      explicitPath,
      fetchImpl,
      timeoutMs,
      ...envOptions(),
    })

  const cacheKeyFor = (explicitPath = "") => resolveEndpointPath(explicitPath, envOptions())

  async function refreshCatalog(explicitPath = "", signal) {
    const key = cacheKeyFor(explicitPath)
    const catalog = await discoverCatalog(makeClient(explicitPath), signal)
    routeCache.set(key, catalog.routes)
    return catalog
  }

  function sendToRoute(route, subpath, search, method, headers, bodyObj, signal) {
    const validated = validateLoopbackHttpUrl(route.baseURL, { allowWildcard: false })
    const targetUrl = `${validated.href.replace(/\/+$/, "")}${subpath}${search}`
    const forwardedBody = JSON.stringify({ ...bodyObj, model: route.upstreamModel })
    return fetchImpl(targetUrl, {
      method,
      headers,
      body: forwardedBody,
      signal,
      redirect: "error",
    })
  }

  return {
    async config(cfg) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER_ID] ??= {
        name: "InferYard",
        npm: SDK_NPM,
        api: VIRTUAL_BASE_URL,
        models: {},
      }
    },

    auth: {
      provider: PROVIDER_ID,
      methods: [
        {
          type: "api",
          keyless: true,
          label: "Auto-discover local InferYard Studio (recommended)",
          async authorize() {
            try {
              const info = await makeClient("").ping()
              return {
                type: "success",
                key: "auto",
                metadata: {
                  mode: "auto",
                  ...(info.endpoint.version ? { studioVersion: info.endpoint.version } : {}),
                },
              }
            } catch (error) {
              return { type: "failed", error: formatConnectError(error) }
            }
          },
        },
        {
          type: "api",
          keyless: true,
          label: "Custom InferYard Studio mcp-endpoint.json path",
          prompts: [
            {
              type: "text",
              key: "endpointPath",
              message: "Path to InferYard Studio mcp-endpoint.json",
              placeholder: "/path/to/InferYard Studio/mcp-endpoint.json",
              validate: (v) => (String(v ?? "").trim() ? undefined : "Enter the path to mcp-endpoint.json"),
            },
          ],
          async authorize(inputs) {
            const endpointPath = typeof inputs?.endpointPath === "string" ? inputs.endpointPath.trim() : ""
            if (!endpointPath) {
              return { type: "failed", error: "Enter the path to InferYard Studio mcp-endpoint.json." }
            }
            try {
              const info = await makeClient(endpointPath).ping()
              return {
                type: "success",
                key: `${CUSTOM_KEY_PREFIX}${info.endpoint.path}`,
                metadata: {
                  mode: "custom",
                  endpointPath: info.endpoint.path,
                  ...(info.endpoint.version ? { studioVersion: info.endpoint.version } : {}),
                },
              }
            } catch (error) {
              return { type: "failed", error: formatConnectError(error) }
            }
          },
        },
      ],

      async loader(getAuth) {
        const initialAuth = await getAuth()
        if (!isAuthorized(initialAuth)) return {}
        return {
          baseURL: VIRTUAL_BASE_URL,
          apiKey: PLACEHOLDER_API_KEY,
          async fetch(input, init = {}) {
            const currentAuth = await getAuth()
            if (!isAuthorized(currentAuth)) {
              return openaiErrorResponse(401, "InferYard provider is not connected. Run sign-in first.", {
                type: "authentication_error",
                code: "not_connected",
              })
            }
            const explicitPath = explicitPathFromAuth(currentAuth)
            const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
            const method = String(init?.method ?? (input instanceof Request ? input.method : "POST")).toUpperCase()
            const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url ?? ""
            let subpath, search
            try {
              ;({ subpath, search } = extractSubpath(rawUrl))
            } catch {
              return openaiErrorResponse(400, "Invalid InferYard request URL.", {
                type: "invalid_request_error",
                code: "invalid_url",
              })
            }

            // Serve OpenAI /v1/models locally from Studio MCP discovery.
            if (method === "GET" && (subpath === "/models" || subpath === "/models/")) {
              try {
                const catalog = await refreshCatalog(explicitPath, signal)
                const data = Object.keys(catalog.models).map((id) => ({
                  id,
                  object: "model",
                  owned_by: "inferyard",
                }))
                return new Response(JSON.stringify({ object: "list", data }), {
                  status: 200,
                  headers: { "content-type": "application/json; charset=utf-8" },
                })
              } catch (error) {
                if (signal?.aborted) throw error
                return openaiErrorResponse(503, formatConnectError(error), {
                  type: "server_error",
                  code: "studio_unavailable",
                })
              }
            }

            if (method !== "POST") {
              return openaiErrorResponse(405, `InferYard provider does not support ${method} ${subpath || "/"}.`, {
                type: "invalid_request_error",
                code: "method_not_allowed",
              })
            }

            let bodyText
            try {
              bodyText = await readBodyText(input, init)
            } catch {
              return openaiErrorResponse(400, "Failed to read request body.", {
                type: "invalid_request_error",
                code: "invalid_body",
              })
            }

            let body
            try {
              body = JSON.parse(bodyText)
            } catch {
              return openaiErrorResponse(400, "Request body must be valid JSON.", {
                type: "invalid_request_error",
                code: "invalid_json",
              })
            }
            if (!body || typeof body !== "object" || Array.isArray(body)) {
              return openaiErrorResponse(400, "Request body must be a JSON object.", {
                type: "invalid_request_error",
                code: "invalid_json",
              })
            }
            const requestedModel = typeof body.model === "string" ? body.model.trim() : ""
            if (!requestedModel) {
              return openaiErrorResponse(400, "Request body is missing a model name.", {
                type: "invalid_request_error",
                code: "missing_model",
              })
            }

            const key = cacheKeyFor(explicitPath)
            // Studio's gateway may move to another port when Studio restarts, and its old port may
            // then belong to another program: always ask Studio where "current" goes.
            let route = requestedModel === CURRENT_MODEL ? undefined : routeCache.get(key)?.get(requestedModel)
            if (!route) {
              try {
                const catalog = await refreshCatalog(explicitPath, signal)
                route = catalog.routes.get(requestedModel)
              } catch (error) {
                if (signal?.aborted) throw error
                return openaiErrorResponse(503, formatConnectError(error), {
                  type: "server_error",
                  code: "studio_unavailable",
                })
              }
            }

            if (!route) {
              return openaiErrorResponse(
                503,
                `InferYard model service "${requestedModel}" is not currently running. Start it in InferYard Studio and retry.`,
                { type: "server_error", code: "model_not_running" },
              )
            }

            const headers = buildUpstreamHeaders(input, init)
            try {
              return await sendToRoute(route, subpath, search, method, headers, body, signal)
            } catch (firstError) {
              if (signal?.aborted) throw firstError
              // Connection failure before response: refresh once in case the service restarted on a new port.
              let refreshedRoute
              try {
                const catalog = await refreshCatalog(explicitPath, signal)
                refreshedRoute = catalog.routes.get(requestedModel)
              } catch (refreshError) {
                if (signal?.aborted) throw refreshError
                return openaiErrorResponse(503, formatConnectError(refreshError), {
                  type: "server_error",
                  code: "studio_unavailable",
                })
              }
              if (!refreshedRoute) {
                return openaiErrorResponse(
                  503,
                  `InferYard model service "${requestedModel}" is no longer running. Start it in InferYard Studio and retry.`,
                  { type: "server_error", code: "model_not_running" },
                )
              }
              if (
                refreshedRoute.baseURL !== route.baseURL ||
                refreshedRoute.upstreamModel !== route.upstreamModel
              ) {
                try {
                  return await sendToRoute(refreshedRoute, subpath, search, method, headers, body, signal)
                } catch (retryError) {
                  if (signal?.aborted) throw retryError
                }
              }
              return openaiErrorResponse(
                503,
                `InferYard model service "${requestedModel}" is unreachable on its local endpoint. Check the service status in InferYard Studio.`,
                { type: "server_error", code: "service_unreachable" },
              )
            }
          },
        }
      },
    },

    provider: {
      id: PROVIDER_ID,
      async models(provider, { auth } = {}) {
        if (!isAuthorized(auth)) return provider?.models ?? {}
        const explicitPath = explicitPathFromAuth(auth)
        try {
          const catalog = await refreshCatalog(explicitPath)
          return catalog.models
        } catch (error) {
          throw Object.assign(new Error(formatConnectError(error)), {
            code: error?.code || "studio_unavailable",
            signIn: "kept",
          })
        }
      },
    },
  }
}

export const InferYardPlugin = async () => createPlugin()
export const _internal = {
  createPlugin,
  explicitPathFromAuth,
  extractSubpath,
  buildCatalog,
  PROVIDER_ID,
  VIRTUAL_BASE_URL,
}
