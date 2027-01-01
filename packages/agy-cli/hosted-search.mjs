// magpie's page fetch for a session that answers a client's web search with
// agy's own search_web ("Web fetch in native search", native_web_fetch): agy
// has no tool that reads a page, so the bridge gives the model a web_fetch
// tool and runs it against magpie's local loopback /mcp/magpie/web-search
// endpoint, which downloads the page itself from public addresses. A hosted
// web_fetch_* tool the client declared is answered with Anthropic's
// server_tool_use and web_fetch_tool_result blocks; the one added for a
// client that offered only its search is the session's alone.

import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const NATIVE_WEB_FETCH_OPTION = "native_web_fetch"

const HOSTED_WEB_SEARCH_RE = /^web_search(?:_\d{8}|_latest)?$/
const HOSTED_WEB_FETCH_RE = /^web_fetch(?:_\d{8}|_latest)?$/

const DEFAULT_FETCH_TIMEOUT_MS = 30_000
// agy fails an ide-tools MCP call after a fixed 180s; cap total batch wall time
// well below that so a hung fetch never triggers an agy MCP timeout.
const DEFAULT_BATCH_DEADLINE_MS = 120_000
const DEFAULT_FETCH_MAX_CHARS = 20_000
const MAX_FETCH_MAX_CHARS = 100_000
const DEFAULT_MCP_MAX_CHARS = 7_500
// The bounds of a native search session's web_fetch: URLs a call, fetches in
// flight and uses a turn. A fetched page can tell the model to fetch more,
// and a client that offered only its search is shown none of it, so each
// stays bounded here:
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
    async run(fn, signal) {
      signal?.throwIfAborted()
      if (free > 0) free--
      else await new Promise((resolve, reject) => {
        const start = () => {
          signal?.removeEventListener("abort", abort)
          resolve()
        }
        const abort = () => {
          waiting.splice(waiting.indexOf(start), 1)
          reject(signal.reason)
        }
        waiting.push(start)
        signal?.addEventListener("abort", abort, { once: true })
      })
      try {
        signal?.throwIfAborted()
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

// The names a list of sites goes under in the vendors' web search tools:
// Anthropic's, OpenAI's (in filters), xAI's, OpenRouter's, Perplexity's.
const SITE_LISTS = new Set(["allowed_domains", "blocked_domains", "excluded_domains", "include_domains", "exclude_domains", "search_domain_filter", "excludeDomains"])

// heldToSites is whether a hosted web search is held to some sites or kept
// off some (plugins#3224). agy's search_web searches the whole web and has no
// setting for it, so such a search is left out.
export function heldToSites(said, depth = 0) {
  if (!said || typeof said !== "object" || depth > 3) return false
  return Object.entries(said).some(([name, v]) => {
    if (!SITE_LISTS.has(name)) return heldToSites(v, depth + 1)
    return Array.isArray(v) ? v.some((s) => String(s ?? "").trim()) : v != null && v !== ""
  })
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

// A list of sites as sent. What is no name of a site (or no list at all) is
// kept as one that can't be read: nothing is allowed by it, and everything
// shut out (matchesDomain), rather than the page reader let loose.
const UNREAD_SITE = "?"
function cleanDomainList(value) {
  if (value === undefined || value === null) return []
  return (Array.isArray(value) ? value : [value])
    .map((item) => (typeof item === "string" ? item.trim() : UNREAD_SITE))
    .filter(Boolean)
}

// Converts an Anthropic hosted web_fetch_* tool declaration into:
//   - mcpTool: pure MCP tool spec exposed to agy
//   - config: internal metadata kept on Proc.hostedTools (never sent to agy)
// fetchBatch is how many URLs one web_fetch call takes, as the tool tells the
// model.
export function buildHostedTool(tool, { fetchBatch = NATIVE_FETCH_MAX_URLS } = {}) {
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

// A host as it is compared: lower case, punycode, no dot at its end; "" for
// what is no host's name.
function plainHost(host) {
  try {
    const h = new URL("http://" + host).hostname.replace(/\.$/, "")
    return /^([a-z0-9_.-]+|\[[0-9a-f:.]+\])$/.test(h) ? h : ""
  } catch {
    return ""
  }
}

// A URL's path as it is compared: its ASCII decoded, and no empty, "." or
// ".." part left in it. "" is the whole site's.
function plainPath(path) {
  const kept = []
  const decoded = new URL("http://x/" + path.replace(/^\/+/, "")).pathname
    .replace(/%([0-9a-f]{2})/gi, (raw, hex) => (parseInt(hex, 16) < 0x80 ? String.fromCharCode(parseInt(hex, 16)) : raw.toUpperCase()))
  for (const part of decoded.split("/")) {
    if (part === "..") kept.pop()
    else if (part && part !== ".") kept.push(part)
  }
  return kept.length ? "/" + kept.join("/") : ""
}

// A site as allowed_domains and blocked_domains name one: its host, and the
// path under it; null for what names none.
function readSite(said) {
  const s = said.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[?#].*$/s, "")
  const slash = s.indexOf("/")
  const host = plainHost((slash < 0 ? s : s.slice(0, slash)).replace(/^\*\./, ""))
  return host ? { host, path: slash < 0 ? "" : plainPath(s.slice(slash)) } : null
}

// Whether text is pattern, where "*" stands for anything; when open, only
// begins with it.
function starMatch(text, pattern, open) {
  const parts = pattern.split("*")
  if (!text.startsWith(parts[0])) return false
  if (parts.length === 1) return open || text === pattern
  const last = open ? "" : parts.pop()
  let at = parts[0].length
  for (const part of parts.slice(1)) {
    const i = text.indexOf(part, at)
    if (i < 0) return false
    at = i + part.length
  }
  return text.length - at >= last.length && text.endsWith(last)
}

// Whether a page is on a site, as magpie's own search reads the two lists: a
// host is its subdomains too, "www." or not, and a path is what is below it.
// A site shut out is read wide: whatever its path goes on with, in either
// case of letters, and a page or a site that can't be read is on it.
export function matchesDomain(rawUrl, domain, { shut = false } = {}) {
  const site = readSite(domain)
  let page
  try {
    page = new URL(rawUrl)
  } catch {
    return shut
  }
  const h = plainHost(page.hostname)
  if (!site || !h) return shut
  if (h !== site.host && !h.endsWith("." + site.host) && "www." + h !== site.host) return false
  if (!site.path) return true
  const path = plainPath(page.pathname)
  if (shut) return starMatch(path.toLowerCase(), site.path.toLowerCase(), true)
  const parts = path.split("/")
  return site.path.split("/").every((part, i) => i < parts.length && starMatch(parts[i], part, false))
}

export function domainAllowed(rawUrl, allowedDomains = [], blockedDomains = []) {
  if (allowedDomains.length && !allowedDomains.some((d) => matchesDomain(rawUrl, d))) return false
  if (blockedDomains.some((d) => matchesDomain(rawUrl, d, { shut: true }))) return false
  return true
}

// Whether the page Magpie read is one the lists let through: its answer
// begins with the URL it was read from after redirects, and one that
// doesn't say isn't taken for one of theirs.
function readWithin(pageText, config) {
  if (!config.allowedDomains?.length && !config.blockedDomains?.length) return true
  return domainAllowed(/^URL: (\S+)/.exec(pageText)?.[1] ?? "", config.allowedDomains, config.blockedDomains)
}

function nonNegativeInt(value, fallback = 0) {
  if (value === undefined || value === null || value === "") return fallback
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : -1
}

export function extractFetchTasksInfo(args, { maxBatch = NATIVE_FETCH_MAX_URLS } = {}) {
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
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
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

// Executes a hosted web_fetch MCP call (one URL or several) and emits
// Anthropic server_tool_use / web_fetch_tool_result events onto `emit`.
// The tool's bounds are config.limits, else nativeFetchLimits: URLs a call,
// fetches in flight, and uses a turn when the client's tool names no
// max_uses. A session's calls of one step run at once, so they are bounded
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
  const limits = config?.limits ?? nativeFetchLimits(env)
  const extracted = extractFetchTasksInfo(args, { maxBatch: limits.maxBatch })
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

  const maxUses = config?.maxUses ?? limits.maxUses
  let remainingUses = Math.max(0, maxUses - usedCount)
  let reserved = 0
  const live = typeof usedNow === "function"
  const usesLeft = () => live ? Math.max(0, maxUses - usedNow()) : remainingUses
  const runAll = slots
    ? (fn) => Promise.all(items.map((item) => slots.run(() => fn(item))))
    : (fn) => runBatchWithConcurrency(items, limits.concurrency, fn)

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
      if (!readWithin(pageText, config)) {
        emit?.({
          type: "server_tool_result",
          id,
          resultType: "web_fetch_tool_result",
          content: { type: "web_fetch_tool_result_error", error_code: "url_not_allowed" },
          counted: false,
          kind: "web_fetch",
        })
        return { url: item.url, ok: false, text: "Web fetch failed (url_not_allowed): it redirects to a site this request doesn't allow." }
      }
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
  return executeHostedWebFetch(config, args, opts)
}
