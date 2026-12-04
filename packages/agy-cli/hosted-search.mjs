// In-bridge batched execution for Anthropic hosted web_search / web_fetch
// tools via magpie's local loopback /mcp/magpie/web-search endpoint.
//
// When enabled via Magpie's `hosted_search` provider switch (off by default),
// `agy-cli` advertises provider-level `searches: true` in `config` so Magpie
// passes Anthropic requests carrying hosted `web_search_*` / `web_fetch_*`
// tools straight to the plugin instead of running its outer serial loop.
// The bridge exposes batch-capable MCP tools inside the live `agy` session,
// runs at most 2 MCP calls in flight per batch, streams native Anthropic
// `server_tool_use` and `web_search_tool_result` / `web_fetch_tool_result`
// blocks, and hands results back without dropping the live session.

import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const HOSTED_SEARCH_OPTION = "hosted_search"
export const NATIVE_WEB_FETCH_OPTION = "native_web_fetch"

const HOSTED_WEB_SEARCH_RE = /^web_search(?:_\d{8}|_latest)?$/
const HOSTED_WEB_FETCH_RE = /^web_fetch(?:_\d{8}|_latest)?$/

const DEFAULT_SEARCH_COUNT = 6
const MAX_SEARCH_COUNT = 20
const MAX_SEARCH_BATCH = 10
const MAX_FETCH_BATCH = 3
const MAX_BATCH_CONCURRENCY = 2
const DEFAULT_MAX_USES = 20
const DEFAULT_SEARCH_TIMEOUT_MS = 30_000
const DEFAULT_FETCH_TIMEOUT_MS = 30_000
// agy fails an ide-tools MCP call after a fixed 180s; cap total batch wall time
// well below that so a hung search backend never triggers an agy MCP timeout.
const DEFAULT_BATCH_DEADLINE_MS = 120_000
const DEFAULT_FETCH_MAX_CHARS = 20_000
const MAX_FETCH_MAX_CHARS = 100_000
const DEFAULT_MCP_MAX_CHARS = 7_500
const MAX_QUERY_CHARS = 512
// The web_fetch a native search session gets (native_web_fetch) has bounds
// of its own, beside the batched search's 3 URLs a call, 2 in flight and 20
// uses a turn: a model that read search results often reads several of the
// pages. A fetched page can tell the model to fetch more, and a client that
// offered only its search is shown none of it, so each stays bounded here:
// magpie bounds one fetch, not how many run. A user raises one with its
// environment variable (nativeFetchLimits), a plugin option being a switch
// and never a number.
const NATIVE_FETCH_MAX_URLS = 10
const NATIVE_FETCH_CONCURRENCY = 4
const NATIVE_FETCH_MAX_USES = 20

const DEFAULT_USER_AGENT = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"))
    const ver = typeof pkg?.version === "string" && pkg.version.trim() ? pkg.version.trim() : "0.0.0"
    return `agy-cli/${ver}`
  } catch {
    return "agy-cli/0.0.0"
  }
})()

function positiveInt(raw, fallback, max = Number.MAX_SAFE_INTEGER) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback
  const n = Math.floor(Number(raw))
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback
}

export function hostedSearchForcedOff(env = process.env) {
  const raw = String(env?.AGY_BRIDGE_HOSTED_SEARCH ?? "").trim().toLowerCase()
  return raw === "0" || raw === "false" || raw === "off" || raw === "no"
}

export function hostedSearchEnabled(env = process.env, { magpieOption, pluginOptions } = {}) {
  const raw = String(env?.AGY_BRIDGE_HOSTED_SEARCH ?? "").trim().toLowerCase()
  if (raw === "1" || raw === "true" || raw === "on" || raw === "yes") return true
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false
  if (typeof magpieOption === "boolean") return magpieOption
  if (typeof pluginOptions?.hosted_search === "boolean") return pluginOptions.hosted_search
  if (typeof pluginOptions?.hostedSearch === "boolean") return pluginOptions.hostedSearch
  return false
}

export function nativeWebFetchEnabled(env = process.env, { magpieOption, pluginOptions } = {}) {
  const raw = String(env?.AGY_BRIDGE_NATIVE_WEB_FETCH ?? "").trim().toLowerCase()
  if (raw === "1" || raw === "true" || raw === "on" || raw === "yes") return true
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false
  if (typeof magpieOption === "boolean") return magpieOption
  if (typeof pluginOptions?.native_web_fetch === "boolean") return pluginOptions.native_web_fetch
  if (typeof pluginOptions?.nativeWebFetch === "boolean") return pluginOptions.nativeWebFetch
  return false
}

// nativeFetchLimits are the bounds of a native search session's web_fetch:
// URLs a call, fetches in flight, and uses a turn when the client's own tool
// names no max_uses. Each is a positive whole number from its environment
// variable, with no ceiling of the plugin's, else the default.
export function nativeFetchLimits(env = process.env) {
  return {
    maxBatch: positiveInt(env?.AGY_BRIDGE_NATIVE_FETCH_MAX_URLS, NATIVE_FETCH_MAX_URLS),
    concurrency: positiveInt(env?.AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY, NATIVE_FETCH_CONCURRENCY),
    maxUses: positiveInt(env?.AGY_BRIDGE_NATIVE_FETCH_MAX_USES, NATIVE_FETCH_MAX_USES),
  }
}

// fetchSlots is the in-flight bound the native web_fetch calls of one turn
// share. agy runs the tool calls of one step at once, so a pool each call
// kept for itself would be the bound that many times over: five calls of 10
// URLs ran 20 at a time. run(fn) runs fn once a slot is free.
export function fetchSlots(limit) {
  let free = Math.max(1, limit)
  const waiting = []
  return {
    async run(fn) {
      if (free > 0) free--
      else await new Promise((resolve) => waiting.push(resolve))
      try {
        return await fn()
      } finally {
        const next = waiting.shift()
        if (next) next()
        else free++
      }
    },
  }
}

export function isHostedWebSearchTool(tool) {
  return Boolean(
    tool &&
    typeof tool === "object" &&
    !Array.isArray(tool) &&
    typeof tool.type === "string" &&
    HOSTED_WEB_SEARCH_RE.test(tool.type) &&
    !tool.input_schema,
  )
}

export function isHostedWebFetchTool(tool) {
  return Boolean(
    tool &&
    typeof tool === "object" &&
    !Array.isArray(tool) &&
    typeof tool.type === "string" &&
    HOSTED_WEB_FETCH_RE.test(tool.type) &&
    !tool.input_schema,
  )
}

export function isHostedSearchOrFetchTool(tool) {
  return isHostedWebSearchTool(tool) || isHostedWebFetchTool(tool)
}

function cleanDomainList(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => typeof item === "string" && item.trim())
    .map((item) => item.trim())
}

// Converts an Anthropic hosted web_search_* or web_fetch_* tool declaration
// into:
//   - mcpTool: pure MCP tool spec exposed to agy (supports batched calls)
//   - config: internal metadata kept on Proc.hostedTools (never sent to agy)
// fetchBatch is how many URLs one web_fetch call takes, as the tool tells the
// model: the batched search's 3, or a native search session's own.
export function buildHostedTool(tool, { fetchBatch = MAX_FETCH_BATCH } = {}) {
  if (isHostedWebSearchTool(tool)) {
    const name = typeof tool.name === "string" && tool.name.trim() ? tool.name.trim() : "web_search"
    const allowedDomains = cleanDomainList(tool.allowed_domains)
    const blockedDomains = cleanDomainList(tool.blocked_domains)
    const maxUses = Number.isInteger(tool.max_uses) && tool.max_uses > 0 ? tool.max_uses : null
    const mcpTool = {
      name,
      description:
        "Search the live web for current information, news, releases, docs, or facts. " +
        "When you need multiple searches, pass ALL independent queries together in `queries` in ONE call (up to 10 per call); " +
        "use `query` for a single lookup. Cite the returned URLs.",
      inputSchema: {
        type: "object",
        properties: {
          queries: {
            type: "array",
            items: { type: "string" },
            description: "List of search queries (up to 10 per call) to submit in a single step (preferred whenever you have 2 or more queries).",
          },
          query: {
            type: "string",
            description: "Single search query (use `queries` instead when running multiple searches).",
          },
          count: {
            type: "integer",
            description: "Results per query, 1 to 20 (default 6).",
          },
          recency_days: {
            type: "integer",
            description: "Optional: only include pages from the last N days.",
          },
        },
      },
    }
    return {
      mcpTool,
      config: {
        kind: "web_search",
        name,
        type: tool.type,
        allowedDomains,
        blockedDomains,
        maxUses,
      },
    }
  }
  if (isHostedWebFetchTool(tool)) {
    const name = typeof tool.name === "string" && tool.name.trim() ? tool.name.trim() : "web_fetch"
    const allowedDomains = cleanDomainList(tool.allowed_domains)
    const blockedDomains = cleanDomainList(tool.blocked_domains)
    const maxUses = Number.isInteger(tool.max_uses) && tool.max_uses > 0 ? tool.max_uses : null
    const maxContentTokens = Number.isInteger(tool.max_content_tokens) && tool.max_content_tokens > 0
      ? tool.max_content_tokens
      : null
    const mcpTool = {
      name,
      description:
        "Fetch readable text from http(s) web pages. " +
        "Use `url` (with optional `offset`) to read or continue a single page, `urls` to preview up to " + fetchBatch + " pages from the start in one step, " +
        "or `requests` when fetching multiple pages with per-URL `offset` values.",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Single http(s) URL to fetch (required when continuing a page with `offset` > 0).",
          },
          urls: {
            type: "array",
            items: { type: "string" },
            description: "Up to " + fetchBatch + " http(s) URLs to fetch in one step from the start (offset 0 only).",
          },
          requests: {
            type: "array",
            description: "Up to " + fetchBatch + " per-URL fetch requests, each with its own `url` and optional `offset` / `max_chars`.",
            items: {
              type: "object",
              properties: {
                url: { type: "string" },
                offset: { type: "integer" },
                max_chars: { type: "integer" },
              },
              required: ["url"],
            },
          },
          max_chars: {
            type: "integer",
            description: "Maximum characters to return per page (default 20000 when spilled-output reading is available; inline-only clients cap each reply under 7500 UTF-8 bytes and report the exact `offset` to continue).",
          },
          offset: {
            type: "integer",
            description: "Character offset for continuing a single `url` (default 0; do not combine non-zero `offset` with multiple `urls`).",
          },
        },
      },
    }
    return {
      mcpTool,
      config: {
        kind: "web_fetch",
        name,
        type: tool.type,
        allowedDomains,
        blockedDomains,
        maxUses,
        maxContentTokens,
      },
    }
  }
  return null
}

// Anthropic domain matching: host + subdomains, plus optional path prefix.
export function matchesDomain(rawUrl, domain) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  const slash = domain.indexOf("/")
  const host = (slash < 0 ? domain : domain.slice(0, slash)).replace(/^\*\./, "").toLowerCase()
  const prefix = slash < 0 ? "" : domain.slice(slash)
  const h = parsed.hostname.toLowerCase()
  return (h === host || h.endsWith("." + host)) && (!prefix || parsed.pathname.startsWith(prefix))
}

export function domainAllowed(rawUrl, allowedDomains = [], blockedDomains = []) {
  if (allowedDomains.length && !allowedDomains.some((d) => matchesDomain(rawUrl, d))) return false
  if (blockedDomains.length && blockedDomains.some((d) => matchesDomain(rawUrl, d))) return false
  return true
}

// Detects queries containing only site:/-site: operators (plus boolean glue /
// punctuation) with no real search keywords left. Used purely for validation;
// valid queries are still forwarded verbatim with site: intact.
export function isSiteOnlyQuery(query) {
  const raw = String(query || "").trim()
  if (!raw) return true
  if (!/\bsite:/i.test(raw)) return false
  const stripped = raw
    .replace(/-?\bsite:(?:"[^"]*"|\S+)/gi, " ")
    .replace(/\b(?:OR|AND|NOT)\b/gi, " ")
    .replace(/[()|"']/g, " ")
  return !/[\p{L}\p{N}]/u.test(stripped)
}

export function extractSearchQueriesInfo(args) {
  const maxBatch = MAX_SEARCH_BATCH
  const rawList = []
  if (Array.isArray(args?.queries)) {
    for (const item of args.queries) {
      if (typeof item === "string") rawList.push(item)
    }
  }
  if (typeof args?.query === "string") rawList.push(args.query)
  const seen = new Set()
  const unique = []
  for (const raw of rawList) {
    const q = raw.trim()
    if (!q) continue
    const key = q.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(q)
  }
  const queries = unique.slice(0, maxBatch)
  return { queries, omittedCount: Math.max(0, unique.length - queries.length), maxBatch }
}

export function extractSearchQueries(args) {
  return extractSearchQueriesInfo(args).queries
}

function nonNegativeInt(value, fallback = 0) {
  if (value === undefined || value === null || value === "") return fallback
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : -1
}

export function extractFetchTasksInfo(args, { maxBatch = MAX_FETCH_BATCH } = {}) {
  const topOffset = nonNegativeInt(args?.offset, 0)
  if (topOffset < 0) {
    return { items: [], invalidError: "offset must be a non-negative integer.", omittedCount: 0, maxBatch }
  }

  const rawItems = []
  if (Array.isArray(args?.requests) && args.requests.length > 0) {
    for (const req of args.requests) {
      if (!req || typeof req !== "object" || typeof req.url !== "string") continue
      const u = req.url.trim()
      if (!u) continue
      const itemOffset = nonNegativeInt(req.offset, 0)
      if (itemOffset < 0) {
        return { items: [], invalidError: `offset for ${u} must be a non-negative integer.`, omittedCount: 0, maxBatch }
      }
      rawItems.push({ url: u, offset: itemOffset, maxChars: req.max_chars })
    }
  }

  const urlStrings = []
  if (Array.isArray(args?.urls)) {
    for (const item of args.urls) {
      if (typeof item === "string" && item.trim()) urlStrings.push(item.trim())
    }
  }
  if (typeof args?.url === "string" && args.url.trim()) {
    urlStrings.push(args.url.trim())
  }
  const uniquePlainUrls = [...new Set(urlStrings)]
  if (topOffset > 0 && uniquePlainUrls.length > 1) {
    return {
      items: [],
      multiUrlOffsetError: true,
      attemptedUrl: uniquePlainUrls[0],
      offset: topOffset,
      omittedCount: 0,
      maxBatch,
    }
  }
  for (const u of uniquePlainUrls) {
    rawItems.push({ url: u, offset: topOffset, maxChars: undefined })
  }

  const seen = new Set()
  const unique = []
  for (const item of rawItems) {
    const key = `${item.url}#${item.offset}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(item)
  }
  const items = unique.slice(0, maxBatch)
  return { items, omittedCount: Math.max(0, unique.length - items.length), maxBatch }
}

export function extractFetchUrlsInfo(args) {
  const info = extractFetchTasksInfo(args)
  return { urls: info.items.map((it) => it.url), omittedCount: info.omittedCount, maxBatch: info.maxBatch }
}

export function extractFetchUrls(args) {
  return extractFetchUrlsInfo(args).urls
}

// Parses magpie's /mcp/magpie/web-search text response:
//   1. Title — https://example.com/a
//   Snippet text...
//
//   2. Another Title — Sub — https://example.com/b
//   Snippet text...
const HEADER_RE = /^(\d+)\.\s+(?:(.+)\s+[—–-]\s+)?(https?:\/\/\S+)\s*$/

export function parseMagpieSearchText(text) {
  if (typeof text !== "string" || !text.trim()) return []
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  const hits = []
  let current = null
  for (const line of lines) {
    const match = HEADER_RE.exec(line.trim())
    if (match) {
      if (current) {
        current.snippet = current.snippetLines.join("\n").trim()
        delete current.snippetLines
        hits.push(current)
      }
      const rawUrl = match[3].replace(/[)>.,;]+$/, "")
      let title = (match[2] || "").trim()
      if (!title) {
        try { title = new URL(rawUrl).hostname } catch { title = rawUrl }
      }
      current = { title, url: rawUrl, snippetLines: [] }
      continue
    }
    if (current) current.snippetLines.push(line)
  }
  if (current) {
    current.snippet = current.snippetLines.join("\n").trim()
    delete current.snippetLines
    hits.push(current)
  }
  return hits
}

function findPortableMagpieDataDir() {
  try {
    let dir = path.dirname(fileURLToPath(import.meta.url))
    for (let i = 0; i < 10; i++) {
      const dataDir = path.join(dir, "data")
      if (fs.existsSync(path.join(dataDir, "settings.json")) || fs.existsSync(path.join(dataDir, "gateway.json"))) {
        return dataDir
      }
      const up = path.dirname(dir)
      if (up === dir) break
      dir = up
    }
  } catch {}
  return ""
}

// Matches magpie's own internal/appdir/appdir.go: portable installs (`data`
// folder beside Magpie) come first, then $XDG_CONFIG_HOME/magpie, then
// ~/.config/magpie on every OS.
export function magpieConfigDirs(env = process.env) {
  const explicit = String(env?.AGY_BRIDGE_MAGPIE_CONFIG_DIR || "").trim()
  if (explicit) return [explicit]
  const magpieDir = String(env?.MAGPIE_CONFIG_DIR || "").trim()
  if (magpieDir) return [magpieDir]

  const dirs = []
  const push = (d) => {
    if (d && !dirs.includes(d)) dirs.push(d)
  }
  push(findPortableMagpieDataDir())
  const xdg = String(env?.XDG_CONFIG_HOME || "").trim()
  if (xdg) {
    push(path.join(xdg, "magpie"))
    return dirs
  }
  const home = String(env?.HOME || env?.USERPROFILE || os.homedir() || "").trim()
  if (home) push(path.join(home, ".config", "magpie"))
  return dirs
}

export function isLoopbackHost(hostname) {
  const h = String(hostname || "").trim().replace(/^\[|\]$/g, "").toLowerCase()
  if (h === "localhost" || h === "::1" || h === "0:0:0:0:0:0:0:1") return true
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  return Boolean(m && Number(m[1]) <= 255 && Number(m[2]) <= 255 && Number(m[3]) <= 255)
}

export function isLoopbackUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim())
    return isLoopbackHost(parsed.hostname)
  } catch {
    return false
  }
}

// Auto-discovered endpoints only accept loopback addresses (wildcard binds map
// to 127.0.0.1). Non-loopback URLs require setting AGY_BRIDGE_SEARCH_URL.
function normalizeAddrToHttpBase(addr) {
  const s = String(addr || "").trim()
  if (!s) return ""
  if (/^https?:\/\//i.test(s)) {
    try {
      const parsed = new URL(s)
      if (!isLoopbackHost(parsed.hostname)) return ""
      return s.replace(/\/+$/, "")
    } catch {
      return ""
    }
  }
  const m = /^(?:\[(::|::1|[^\]]+)\]|([^:]*)):(\d+)$/.exec(s)
  if (!m) return ""
  const hostRaw = m[1] || m[2] || ""
  const port = m[3]
  const host = !hostRaw || hostRaw === "0.0.0.0" || hostRaw === "::" || hostRaw === "*" ? "127.0.0.1" : hostRaw
  if (!isLoopbackHost(host)) return ""
  const bracketed = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
  return `http://${bracketed}:${port}`
}

function readConfiguredHttpBase(dir) {
  try {
    const gw = JSON.parse(fs.readFileSync(path.join(dir, "gateway.json"), "utf8"))
    const base = normalizeAddrToHttpBase(gw?.addr)
    if (base) return base
  } catch {}
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"))
    const addrBase = normalizeAddrToHttpBase(settings?.addr ?? settings?.gatewayAddr)
    if (addrBase) return addrBase
    const rawPort = settings?.port ?? settings?.gatewayPort ?? settings?.listen
    const portBase = normalizeAddrToHttpBase(rawPort)
    if (portBase) return portBase
    const port = Number(rawPort)
    if (Number.isInteger(port) && port > 0 && port < 65536) return `http://127.0.0.1:${port}`
  } catch {}
  return ""
}

export function resolveSearchEndpoint(env = process.env) {
  const explicit = String(env?.AGY_BRIDGE_SEARCH_URL || "").trim()
  if (explicit) return explicit
  const fromAddr = normalizeAddrToHttpBase(env?.MAGPIE_ADDR)
  if (fromAddr) return `${fromAddr}/mcp/magpie/web-search`
  for (const dir of magpieConfigDirs(env)) {
    const base = readConfiguredHttpBase(dir)
    if (base) return `${base}/mcp/magpie/web-search`
  }
  return "http://127.0.0.1:3425/mcp/magpie/web-search"
}

// Loopback calls to Magpie's MCP server need no key at all (sending a key from
// caller-keys.json would charge another caller's limits/attribution or hit 403
// on restricted keys). Only non-loopback AGY_BRIDGE_SEARCH_URL endpoints use an
// explicitly configured AGY_BRIDGE_SEARCH_KEY.
export function resolveSearchApiKey(env = process.env, endpoint = "") {
  const target = endpoint || resolveSearchEndpoint(env)
  if (isLoopbackUrl(target)) return ""
  return String(env?.AGY_BRIDGE_SEARCH_KEY || "").trim()
}

function parseMcpBody(rawText, contentType = "") {
  const text = String(rawText || "").trim()
  if (!text) throw new Error("empty MCP search response")
  if (contentType.includes("text/event-stream") || text.startsWith("event:") || text.startsWith("data:")) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean)
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(dataLines[i])
      } catch {}
    }
    throw new Error("unparseable SSE response from MCP search endpoint")
  }
  return JSON.parse(text)
}

function mcpTextOf(result) {
  if (!result || typeof result !== "object") return ""
  if (Array.isArray(result.content)) {
    return result.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n")
  }
  if (typeof result.text === "string") return result.text
  return ""
}

function sanitizeErrorMessage(err) {
  return String(err?.message || err || "search failed")
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .replace(/\b(?:sk|tvly|mpk|ksk)[-_][A-Za-z0-9._-]{6,}/gi, "***")
    .slice(0, 300)
}

let rpcSerial = 0

async function callMagpieMcpTool(toolName, toolArgs, {
  signal,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  userAgent = DEFAULT_USER_AGENT,
} = {}) {
  const endpoint = resolveSearchEndpoint(env)
  const apiKey = resolveSearchApiKey(env, endpoint)
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": userAgent || DEFAULT_USER_AGENT,
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  }
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: ++rpcSerial,
      method: "tools/call",
      params: { name: toolName, arguments: toolArgs },
    }),
    signal: combinedSignal,
  })
  const raw = await res.text()
  if (!res.ok) {
    let detail = raw.slice(0, 200)
    try {
      const parsed = JSON.parse(raw)
      detail = parsed?.error?.message || detail
    } catch {}
    const err = new Error(`MCP ${toolName} HTTP ${res.status}: ${detail}`)
    err.status = res.status
    throw err
  }
  const payload = parseMcpBody(raw, res.headers?.get?.("content-type") || "")
  if (payload?.error) {
    const err = new Error(`MCP ${toolName} error: ${payload.error.message || JSON.stringify(payload.error)}`)
    err.code = payload.error.code
    throw err
  }
  const result = payload?.result ?? {}
  const text = mcpTextOf(result)
  if (result.isError) {
    const err = new Error(text || `MCP ${toolName} returned isError`)
    err.isToolError = true
    throw err
  }
  return text
}

function newServerToolId() {
  return "srvtoolu_" + randomBytes(12).toString("hex")
}

function errorCodeOf(err) {
  if (err?.status === 429) return "too_many_requests"
  return "unavailable"
}

function formatHitsForModel(hits) {
  if (!hits.length) return "No results found."
  return hits
    .map((hit, i) => `${i + 1}. ${hit.title} — ${hit.url}${hit.snippet ? "\n" + hit.snippet : ""}`)
    .join("\n\n")
}

function sliceUtf8CodePoints(text, maxBytes) {
  const s = String(text || "")
  if (maxBytes <= 0) return ""
  if (Buffer.byteLength(s, "utf8") <= maxBytes) return s
  let lo = 0
  let hi = s.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (Buffer.byteLength(s.slice(0, mid), "utf8") <= maxBytes) lo = mid
    else hi = mid - 1
  }
  if (lo > 0 && s.charCodeAt(lo - 1) >= 0xd800 && s.charCodeAt(lo - 1) <= 0xdbff) lo--
  return s.slice(0, lo)
}

function truncateUtf8(text, maxBytes) {
  const s = String(text || "")
  if (maxBytes <= 0) return ""
  if (Buffer.byteLength(s, "utf8") <= maxBytes) return s
  const suffix = "…"
  const limit = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"))
  return sliceUtf8CodePoints(s, limit).trimEnd() + suffix
}

function compactWhitespace(text) {
  return String(text || "").replace(/\s+/g, " ").trim()
}

// agy spills any single MCP tool response above ~10 KB (10,240 bytes) to disk
// and hands the model only a ~9.9 KB head+tail preview, dropping middle queries
// of a batch. Keep the combined search MCP text strictly within `maxBytes`
// while preserving every query section, hit title, and URL.
export function formatSearchOutcomesForModel(outcomes, maxBytes = DEFAULT_MCP_MAX_CHARS) {
  const render = (items) => (
    items.length === 1
      ? items[0].text
      : items.map((o, i) => `=== Search query ${i + 1}: ${o.query} ===\n${o.text}`).join("\n\n")
  )
  const rawCombined = render(outcomes)
  if (Buffer.byteLength(rawCombined, "utf8") <= maxBytes) return rawCombined

  const multi = outcomes.length > 1
  const sepBytes = multi ? 2 * (outcomes.length - 1) : 0
  const headers = multi ? outcomes.map((o, i) => `=== Search query ${i + 1}: ${o.query} ===\n`) : outcomes.map(() => "")
  const headerBytes = headers.reduce((sum, h) => sum + Buffer.byteLength(h, "utf8"), 0)
  const available = Math.max(256, maxBytes - sepBytes - headerBytes)
  const perQueryBytes = Math.max(120, Math.floor(available / outcomes.length))

  const parts = outcomes.map((o, idx) => {
    const header = headers[idx]
    if (!o.ok || !Array.isArray(o.hits) || !o.hits.length) {
      return header + truncateUtf8(compactWhitespace(o.text), perQueryBytes)
    }
    const maxHits = outcomes.length >= 5 ? 3 : outcomes.length >= 3 ? 4 : o.hits.length
    const chosen = o.hits.slice(0, maxHits)
    const perHitBytes = Math.max(80, Math.floor((perQueryBytes - Math.max(0, chosen.length - 1) * 2) / chosen.length))
    const lines = []
    let used = 0
    for (let i = 0; i < chosen.length; i++) {
      const hit = chosen[i]
      const head = `${i + 1}. ${compactWhitespace(hit.title)} — ${hit.url}`
      const headBytes = Buffer.byteLength(head, "utf8")
      const remaining = perQueryBytes - used - (lines.length ? 2 : 0)
      if (lines.length > 0 && headBytes > remaining) break
      const snippetBudget = Math.min(perHitBytes, remaining) - headBytes - 1
      const snippet = snippetBudget >= 32 && hit.snippet
        ? truncateUtf8(compactWhitespace(hit.snippet), snippetBudget)
        : ""
      const entry = snippet ? `${head}\n${snippet}` : truncateUtf8(head, Math.max(60, remaining))
      lines.push(entry)
      used += (lines.length > 1 ? 2 : 0) + Buffer.byteLength(entry, "utf8")
    }
    return header + (lines.length ? lines.join("\n\n") : truncateUtf8(compactWhitespace(o.text), perQueryBytes))
  })
  return truncateUtf8(parts.join("\n\n"), maxBytes)
}

// Matches Magpie's internal/gateway/search_fetch.go `fetchPart` layout:
//   URL: <final>\n
//   Title: <title>\n   (optional)
//   \n
//   <body runes>
//   \n\n[<rem> more characters: call web_fetch with offset=<end> to read on]
const MAGPIE_FETCH_HEADER_RE = /^(URL: [^\n]*\n(?:Title: [^\n]*\n)?\n)/
const MAGPIE_FETCH_FOOTER_RE = /\n\n\[(\d+) more characters: call web_fetch with offset=(\d+) to read on\]\s*$/

// Fits a `web_fetch` page response within `byteBudget` UTF-8 bytes for clients
// that have no file-reading tool to inspect agy's spilled output, computing the
// exact next `offset` in Unicode code points (matching Go `[]rune` indexing in
// Magpie's `fetchPart`).
export function fitMagpieFetchOutput(pageText, url, reqOffset, byteBudget, toolName = "web_fetch") {
  const raw = String(pageText || "")
  const hm = MAGPIE_FETCH_HEADER_RE.exec(raw)
  const header = hm ? hm[1] : ""
  const afterHeader = hm ? raw.slice(header.length) : raw
  const fm = MAGPIE_FETCH_FOOTER_RE.exec(afterHeader)
  const body = fm ? afterHeader.slice(0, fm.index) : afterHeader
  const extraMoreRunes = fm ? Number(fm[1]) : 0

  if (Buffer.byteLength(raw, "utf8") <= byteBudget) {
    if (!fm) return raw
    const totalBodyRunes = Array.from(body).length
    const nextOffset = reqOffset + totalBodyRunes
    const rewritten = `${header}${body}\n\n[${extraMoreRunes} more characters: call ${toolName} with url=${JSON.stringify(url)} and offset=${nextOffset} to read on]`
    return Buffer.byteLength(rewritten, "utf8") <= byteBudget ? rewritten : raw
  }

  const totalChunkRunes = Array.from(body).length
  const totalRemainingFromStart = totalChunkRunes + extraMoreRunes
  // Worst-case footer length with full remaining count and offset digits.
  const sampleFooter = `\n\n[${totalRemainingFromStart} more characters: call ${toolName} with url=${JSON.stringify(url)} and offset=${reqOffset + totalChunkRunes} to read on]`
  const footerReserve = Buffer.byteLength(sampleFooter, "utf8")
  const headerBytes = Buffer.byteLength(header, "utf8")
  const bodyBudget = Math.max(64, byteBudget - headerBytes - footerReserve)
  const keptBody = sliceUtf8CodePoints(body, bodyBudget)
  const keptRunes = Array.from(keptBody).length
  const nextOffset = reqOffset + keptRunes
  const remainingRunes = Math.max(1, totalRemainingFromStart - keptRunes)
  const footer = `\n\n[${remainingRunes} more characters: call ${toolName} with url=${JSON.stringify(url)} and offset=${nextOffset} to read on]`
  return `${header}${keptBody}${footer}`
}

function effectiveMaxUses(config, env = process.env) {
  if (config?.maxUses != null) return config.maxUses
  return positiveInt(env.AGY_BRIDGE_SEARCH_DEFAULT_MAX_USES, DEFAULT_MAX_USES, DEFAULT_MAX_USES)
}

// Per-batch (never process-global) worker pool so each session runs at most
// `concurrency` MCP calls in flight at once without queueing unrelated users.
async function runBatchWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIndex++
      if (idx >= items.length) break
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

function appendBudgetFooters(bodyText, footers, maxMcpBytes) {
  const validFooters = footers.filter(Boolean)
  if (!validFooters.length) return truncateUtf8(bodyText, maxMcpBytes)
  const suffix = "\n\n" + validFooters.join("\n")
  const suffixBytes = Buffer.byteLength(suffix, "utf8")
  const bodyBudget = Math.max(128, maxMcpBytes - suffixBytes)
  return truncateUtf8(bodyText, bodyBudget) + suffix
}

// Executes a hosted web_search MCP call (single or batched, at most 2 in flight)
// and emits Anthropic server_tool_use / web_search_tool_result events onto `emit`.
// Returns { usedDelta, allMaxUsesRejected, mcpResult } for the MCP reply to agy.
export async function executeHostedWebSearch(config, args, {
  emit,
  usedCount = 0,
  rejectedStreak = 0,
  onReserve,
  signal,
  env = process.env,
  fetchImpl = fetch,
  userAgent = DEFAULT_USER_AGENT,
  batchDeadlineMs = DEFAULT_BATCH_DEADLINE_MS,
} = {}) {
  const { queries, omittedCount, maxBatch } = extractSearchQueriesInfo(args)
  if (!queries.length) {
    const id = newServerToolId()
    emit?.({ type: "server_tool_use", id, name: config.name, input: { query: "" } })
    emit?.({
      type: "server_tool_result",
      id,
      resultType: "web_search_tool_result",
      content: { type: "web_search_tool_result_error", error_code: "invalid_tool_input" },
      counted: false,
      kind: "web_search",
    })
    return {
      usedDelta: 0,
      allMaxUsesRejected: false,
      mcpResult: {
        content: [{ type: "text", text: "Web search error: provide a non-empty `queries` array or `query` string." }],
        isError: true,
      },
    }
  }

  const defaultCount = queries.length >= 5 ? 3 : queries.length >= 3 ? 4 : DEFAULT_SEARCH_COUNT
  const count = positiveInt(args?.count, defaultCount, MAX_SEARCH_COUNT)
  const recencyDays = Number.isInteger(args?.recency_days) && args.recency_days > 0 ? args.recency_days : null
  const timeoutMs = positiveInt(env.AGY_BRIDGE_SEARCH_TIMEOUT_MS, DEFAULT_SEARCH_TIMEOUT_MS, 120_000)
  const batchDeadlineAt = Date.now() + positiveInt(batchDeadlineMs, DEFAULT_BATCH_DEADLINE_MS, DEFAULT_BATCH_DEADLINE_MS)
  const maxMcpBytes = positiveInt(env.AGY_BRIDGE_SEARCH_MCP_MAX_CHARS, DEFAULT_MCP_MAX_CHARS, 64_000)

  const maxUses = effectiveMaxUses(config, env)
  let remainingUses = Math.max(0, maxUses - usedCount)
  let reserved = 0

  const outcomes = await runBatchWithConcurrency(queries, MAX_BATCH_CONCURRENCY, async (query) => {
    if (signal?.aborted) {
      return { query, ok: false, skipped: true, text: "Search cancelled.", hits: [] }
    }

    const id = newServerToolId()
    let rejectedCode = null
    let rejectedReason = null
    if (query.length > MAX_QUERY_CHARS) {
      rejectedCode = "query_too_long"
      rejectedReason = "too_long"
    } else if (isSiteOnlyQuery(query)) {
      rejectedCode = "invalid_tool_input"
      rejectedReason = "site_only"
    } else if (remainingUses <= 0) {
      rejectedCode = "max_uses_exceeded"
      rejectedReason = "max_uses"
    }

    if (rejectedCode) {
      emit?.({ type: "server_tool_use", id, name: config.name, input: { query } })
      const content = { type: "web_search_tool_result_error", error_code: rejectedCode }
      emit?.({
        type: "server_tool_result",
        id,
        resultType: "web_search_tool_result",
        content,
        counted: false,
        kind: "web_search",
      })
      let reason
      if (rejectedReason === "site_only") {
        reason = "query contains only site: filter(s) without search keywords; include topic keywords alongside site:."
      } else if (rejectedCode === "max_uses_exceeded") {
        reason = rejectedStreak >= 1
          ? `STOP calling ${config.name}. Search budget for this turn is exhausted (0 remaining). Do NOT call ${config.name} again; write your complete final answer now using only the information already collected.`
          : "maximum search limit reached for this turn; answer now using what you already found."
      } else {
        reason = "query exceeds maximum length."
      }
      return { query, ok: false, rejectedCode, text: `Web search skipped (${rejectedCode}): ${reason}`, hits: [] }
    }

    const msLeft = batchDeadlineAt - Date.now()
    if (msLeft <= 0) {
      return {
        query,
        ok: false,
        skipped: true,
        text: "Web search skipped: batch time limit reached before this query started.",
        hits: [],
      }
    }

    remainingUses--
    reserved++
    onReserve?.(1)
    emit?.({ type: "server_tool_use", id, name: config.name, input: { query } })

    const mcpArgs = {
      query,
      count,
      ...(config.allowedDomains.length ? { allowed_domains: config.allowedDomains } : {}),
      ...(config.blockedDomains.length ? { blocked_domains: config.blockedDomains } : {}),
      ...(recencyDays ? { recency_days: recencyDays } : {}),
    }
    const taskTimeoutMs = Math.min(timeoutMs, msLeft)

    try {
      const rawText = await callMagpieMcpTool("web_search", mcpArgs, { signal, env, fetchImpl, timeoutMs: taskTimeoutMs, userAgent })
      if (signal?.aborted) return { query, ok: false, text: "Search cancelled.", hits: [] }
      let hits = parseMagpieSearchText(rawText)
      const domainFiltered = config.allowedDomains.length > 0 || config.blockedDomains.length > 0
      if (domainFiltered && hits.length) {
        hits = hits.filter((hit) => domainAllowed(hit.url, config.allowedDomains, config.blockedDomains))
      }
      const blocks = hits.map((hit) => ({
        type: "web_search_result",
        url: hit.url,
        title: hit.title,
        encrypted_content: "",
        page_age: null,
      }))
      emit?.({
        type: "server_tool_result",
        id,
        resultType: "web_search_tool_result",
        content: blocks,
        counted: true,
        kind: "web_search",
      })
      const modelText = domainFiltered
        ? formatHitsForModel(hits)
        : (rawText.trim() || "No results found.")
      return { query, ok: true, text: modelText, hits }
    } catch (err) {
      if (signal?.aborted) return { query, ok: false, text: "Search cancelled.", hits: [] }
      const code = errorCodeOf(err)
      emit?.({
        type: "server_tool_result",
        id,
        resultType: "web_search_tool_result",
        content: { type: "web_search_tool_result_error", error_code: code },
        counted: false,
        kind: "web_search",
      })
      return { query, ok: false, text: `Web search failed (${code}): ${sanitizeErrorMessage(err)}`, hits: [] }
    }
  })

  const allMaxUsesRejected = outcomes.length > 0 && outcomes.every((o) => o.rejectedCode === "max_uses_exceeded")
  const anyOk = outcomes.some((o) => o.ok)
  let combined
  if (allMaxUsesRejected && rejectedStreak >= 1) {
    combined = `STOP calling ${config.name}. Your search budget for this turn is exhausted (0 remaining). Do NOT call ${config.name} again; write your complete final answer right now using only the results already collected.`
  } else {
    const footers = []
    if (omittedCount > 0 && remainingUses > 0) {
      footers.push(`[Note: capped at ${maxBatch} queries per call (${omittedCount} omitted); call ${config.name} again for remaining queries if needed.]`)
    }
    if (reserved > 0) {
      if (remainingUses === 0) {
        footers.push(`[Search budget: 0 searches remaining for this turn. Do not call ${config.name} again; write your final answer now using the results collected so far.]`)
      } else if (remainingUses <= 5) {
        footers.push(`[Search budget: ${remainingUses} search${remainingUses === 1 ? "" : "es"} remaining for this turn.]`)
      }
    }
    const footerBytes = footers.length ? Buffer.byteLength("\n\n" + footers.join("\n"), "utf8") : 0
    const body = formatSearchOutcomesForModel(outcomes, Math.max(256, maxMcpBytes - footerBytes))
    combined = appendBudgetFooters(body, footers, maxMcpBytes)
  }

  return {
    usedDelta: reserved,
    allMaxUsesRejected,
    mcpResult: {
      content: [{ type: "text", text: combined }],
      isError: !anyOk,
    },
  }
}

// Executes a hosted web_fetch MCP call (single or batched, at most 2 in flight)
// and emits Anthropic server_tool_use / web_fetch_tool_result events onto `emit`.
// A native search session's tool carries its own bounds in config.limits
// (nativeFetchLimits): URLs a call, fetches in flight, and uses a turn when
// the client's tool names no max_uses. The batched search's keeps the fixed
// ones. A native session's calls of one step run at once, so they are bounded
// together: usedNow is the turn's uses as they stand, read as each URL takes
// one (usedCount, read as a call began, would give every call the whole
// budget), and slots (fetchSlots) is the turn's one in-flight bound.
export async function executeHostedWebFetch(config, args, {
  emit,
  usedCount = 0,
  rejectedStreak = 0,
  canReadSpilled = false,
  onReserve,
  usedNow,
  slots,
  signal,
  env = process.env,
  fetchImpl = fetch,
  userAgent = DEFAULT_USER_AGENT,
  batchDeadlineMs = DEFAULT_BATCH_DEADLINE_MS,
} = {}) {
  const limits = config?.limits
  const extracted = extractFetchTasksInfo(args, limits ? { maxBatch: limits.maxBatch } : undefined)
  if (extracted.multiUrlOffsetError) {
    const id = newServerToolId()
    emit?.({ type: "server_tool_use", id, name: config.name, input: { url: extracted.attemptedUrl, offset: extracted.offset } })
    emit?.({
      type: "server_tool_result",
      id,
      resultType: "web_fetch_tool_result",
      content: { type: "web_fetch_tool_result_error", error_code: "invalid_input" },
      counted: false,
      kind: "web_fetch",
    })
    return {
      usedDelta: 0,
      allMaxUsesRejected: false,
      mcpResult: {
        content: [{
          type: "text",
          text: `Web fetch error (invalid_input): non-zero offset (${extracted.offset}) applies to a single URL only; call ${config.name} with one \`url\` and \`offset\`, or pass per-URL \`requests: [{ url, offset }]\`.`,
        }],
        isError: true,
      },
    }
  }
  if (extracted.invalidError || !extracted.items.length) {
    const id = newServerToolId()
    emit?.({ type: "server_tool_use", id, name: config.name, input: { url: "" } })
    emit?.({
      type: "server_tool_result",
      id,
      resultType: "web_fetch_tool_result",
      content: { type: "web_fetch_tool_result_error", error_code: "invalid_input" },
      counted: false,
      kind: "web_fetch",
    })
    return {
      usedDelta: 0,
      allMaxUsesRejected: false,
      mcpResult: {
        content: [{ type: "text", text: `Web fetch error: ${extracted.invalidError || "provide a valid `url`, `urls`, or `requests` list."}` }],
        isError: true,
      },
    }
  }

  const { items, omittedCount, maxBatch } = extracted
  const perUrlMaxChars = Math.max(1000, Math.floor(MAX_FETCH_MAX_CHARS / items.length))
  const tokenCapChars = config.maxContentTokens
    ? Math.max(256, Math.floor(Math.min(MAX_FETCH_MAX_CHARS, config.maxContentTokens * 4) / items.length))
    : perUrlMaxChars
  const timeoutMs = positiveInt(env.AGY_BRIDGE_FETCH_TIMEOUT_MS, DEFAULT_FETCH_TIMEOUT_MS, 120_000)
  const batchDeadlineAt = Date.now() + positiveInt(batchDeadlineMs, DEFAULT_BATCH_DEADLINE_MS, DEFAULT_BATCH_DEADLINE_MS)
  const maxMcpBytes = positiveInt(env.AGY_BRIDGE_SEARCH_MCP_MAX_CHARS, DEFAULT_MCP_MAX_CHARS, 64_000)
  const configuredMaxChars = env.AGY_BRIDGE_FETCH_MAX_CHARS
    ? positiveInt(env.AGY_BRIDGE_FETCH_MAX_CHARS, DEFAULT_FETCH_MAX_CHARS, MAX_FETCH_MAX_CHARS)
    : null

  const maxUses = limits && config?.maxUses == null ? limits.maxUses : effectiveMaxUses(config, env)
  let remainingUses = Math.max(0, maxUses - usedCount)
  let reserved = 0
  const live = Boolean(limits) && typeof usedNow === "function"
  const usesLeft = () => live ? Math.max(0, maxUses - usedNow()) : remainingUses
  const runAll = limits && slots
    ? (fn) => Promise.all(items.map((item) => slots.run(() => fn(item))))
    : (fn) => runBatchWithConcurrency(items, limits?.concurrency ?? MAX_BATCH_CONCURRENCY, fn)

  const worstCaseFooterBytes = 240
  const bodyBudget = Math.max(512, maxMcpBytes - worstCaseFooterBytes)
  const batchHeaderBytes = items.length > 1
    ? items.reduce((sum, it, i) => sum + Buffer.byteLength(`=== Fetched URL ${i + 1}: ${it.url} ===\n`, "utf8"), 0) + 2 * (items.length - 1)
    : 0
  const perUrlByteBudget = Math.max(384, Math.floor((bodyBudget - batchHeaderBytes) / items.length))

  const outcomes = await runAll(async (item) => {
    if (signal?.aborted) {
      return { url: item.url, ok: false, skipped: true, text: "Fetch cancelled." }
    }

    const id = newServerToolId()
    const input = item.offset > 0 ? { url: item.url, offset: item.offset } : { url: item.url }
    let rejectedCode = null
    let parsed = null
    try { parsed = new URL(item.url) } catch {}
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) rejectedCode = "invalid_input"
    else if (!domainAllowed(item.url, config.allowedDomains, config.blockedDomains)) rejectedCode = "url_not_allowed"
    else if (usesLeft() <= 0) rejectedCode = "max_uses_exceeded"

    if (rejectedCode) {
      emit?.({ type: "server_tool_use", id, name: config.name, input })
      emit?.({
        type: "server_tool_result",
        id,
        resultType: "web_fetch_tool_result",
        content: { type: "web_fetch_tool_result_error", error_code: rejectedCode },
        counted: false,
        kind: "web_fetch",
      })
      return { url: item.url, ok: false, rejectedCode, text: `Web fetch skipped (${rejectedCode}).` }
    }

    const msLeft = batchDeadlineAt - Date.now()
    if (msLeft <= 0) {
      return {
        url: item.url,
        ok: false,
        skipped: true,
        text: "Web fetch skipped: batch time limit reached before this URL started.",
      }
    }

    remainingUses--
    reserved++
    onReserve?.(1)
    emit?.({ type: "server_tool_use", id, name: config.name, input })

    // Clients with a file-read or shell tool handled by `spilled.mjs` can read
    // agy's spilled output, so give them Magpie's full 20,000-character budget.
    // Inline-only chat clients (Kelivo) have none, so keep each MCP reply within
    // `maxMcpBytes` (7500 UTF-8 bytes) and report the exact Go-rune `offset`.
    let reqMaxChars
    const rawMaxChars = item.maxChars ?? args?.max_chars
    if (canReadSpilled) {
      const defaultFull = configuredMaxChars != null
        ? Math.min(configuredMaxChars, perUrlMaxChars)
        : (items.length > 1 ? Math.max(2000, Math.floor(DEFAULT_FETCH_MAX_CHARS / items.length)) : DEFAULT_FETCH_MAX_CHARS)
      reqMaxChars = Math.min(positiveInt(rawMaxChars, defaultFull, perUrlMaxChars), perUrlMaxChars, tokenCapChars)
      if (configuredMaxChars != null) reqMaxChars = Math.min(reqMaxChars, configuredMaxChars)
    } else {
      const inlineProbe = configuredMaxChars ?? Math.min(perUrlMaxChars, Math.max(400, perUrlByteBudget + 512))
      reqMaxChars = Math.min(positiveInt(rawMaxChars, inlineProbe, perUrlMaxChars), inlineProbe, perUrlMaxChars, tokenCapChars)
    }

    const taskTimeoutMs = Math.min(timeoutMs, msLeft)

    try {
      let pageText = await callMagpieMcpTool("web_fetch", {
        url: item.url,
        max_chars: reqMaxChars,
        offset: item.offset,
      }, { signal, env, fetchImpl, timeoutMs: taskTimeoutMs, userAgent })
      if (signal?.aborted) return { url: item.url, ok: false, text: "Fetch cancelled." }
      if (!canReadSpilled) {
        pageText = fitMagpieFetchOutput(pageText, item.url, item.offset, perUrlByteBudget, config.name)
      }
      emit?.({
        type: "server_tool_result",
        id,
        resultType: "web_fetch_tool_result",
        content: {
          type: "web_fetch_result",
          url: item.url,
          content: {
            type: "document",
            source: { type: "text", media_type: "text/plain", data: pageText },
            title: "",
          },
          retrieved_at: new Date().toISOString(),
        },
        counted: true,
        kind: "web_fetch",
      })
      return { url: item.url, ok: true, text: pageText || "(empty page)" }
    } catch (err) {
      if (signal?.aborted) return { url: item.url, ok: false, text: "Fetch cancelled." }
      const code = errorCodeOf(err)
      emit?.({
        type: "server_tool_result",
        id,
        resultType: "web_fetch_tool_result",
        content: { type: "web_fetch_tool_result_error", error_code: code },
        counted: false,
        kind: "web_fetch",
      })
      return { url: item.url, ok: false, text: `Web fetch failed (${code}): ${sanitizeErrorMessage(err)}` }
    }
  })

  const allMaxUsesRejected = outcomes.length > 0 && outcomes.every((o) => o.rejectedCode === "max_uses_exceeded")
  const anyOk = outcomes.some((o) => o.ok)
  if (live) remainingUses = usesLeft()
  const footers = []
  if (omittedCount > 0 && remainingUses > 0) {
    footers.push(`[Note: capped at ${maxBatch} URLs per call (${omittedCount} omitted); call ${config.name} again if needed.]`)
  }
  if (reserved > 0) {
    if (remainingUses === 0) {
      footers.push(`[Fetch budget: 0 fetches remaining for this turn. Answer now using the results collected so far.]`)
    } else if (remainingUses <= 5) {
      footers.push(`[Fetch budget: ${remainingUses} fetch${remainingUses === 1 ? "" : "es"} remaining for this turn.]`)
    }
  }

  let combined
  if (allMaxUsesRejected && rejectedStreak >= 1) {
    combined = `STOP calling ${config.name}. Your fetch budget for this turn is exhausted (0 remaining). Write your complete final answer now using only the information already collected.`
  } else {
    const body = outcomes.length === 1
      ? outcomes[0].text
      : outcomes.map((o, i) => `=== Fetched URL ${i + 1}: ${o.url} ===\n${o.text}`).join("\n\n")
    combined = !canReadSpilled
      ? appendBudgetFooters(body, footers, maxMcpBytes)
      : (footers.length ? `${body}\n\n${footers.join("\n")}` : body)
  }

  return {
    usedDelta: reserved,
    allMaxUsesRejected,
    mcpResult: {
      content: [{ type: "text", text: combined }],
      isError: !anyOk,
    },
  }
}

export async function executeHostedTool(config, args, opts) {
  if (config.kind === "web_fetch") return executeHostedWebFetch(config, args, opts)
  return executeHostedWebSearch(config, args, opts)
}
