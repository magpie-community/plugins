// An optional MCP tool for reading web pages through Magpie's loopback
// /mcp/magpie/web-search endpoint. Portions are adapted from agy-cli's
// hosted-search.mjs (MIT); see LICENSE in this package.
//
// The tool is off by default. When on, agy sees it as
// mcp_magpie_agy_tui_web_fetch, so the existing mcp_magpie_* hook prefix
// allows it without a settings change. This module never contacts a target
// URL itself and never sends a credential.

import fs from "node:fs"
import { isIP } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { TOOL_TOKEN_BUDGET, agyTokens, fitTools } from "./tool-budget.mjs"
import { MCP_SERVER } from "./tool-names.mjs"

export const NATIVE_WEB_FETCH_OPTION = "native_web_fetch"
export const WEB_FETCH_TOOL_NAME = "agy_tui_web_fetch"
export const WEB_FETCH_MCP_NAME = `mcp_${MCP_SERVER}_${WEB_FETCH_TOOL_NAME}`

const INTERNAL_DECLARATION = Object.freeze({ type: "web_fetch", name: WEB_FETCH_TOOL_NAME })

const DEFAULT_FETCH_TIMEOUT_MS = 30_000
const DEFAULT_BATCH_DEADLINE_MS = 120_000
const DEFAULT_FETCH_MAX_CHARS = 20_000
const MAX_FETCH_MAX_CHARS = 100_000
const DEFAULT_MCP_MAX_CHARS = 7_500
const MAX_MCP_RESPONSE_BYTES = 2 * 1024 * 1024

const NATIVE_FETCH_MAX_URLS = 10
const NATIVE_FETCH_CONCURRENCY = 4
const NATIVE_FETCH_MAX_USES = 20

const DEFAULT_USER_AGENT = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"))
    const ver = typeof pkg?.version === "string" && pkg.version.trim() ? pkg.version.trim() : "0.0.0"
    return `agy-tui/${ver}`
  } catch {
    return "agy-tui/0.0.0"
  }
})()

function positiveInt(raw, fallback, max = Number.MAX_SAFE_INTEGER) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback
  const n = Math.floor(Number(raw))
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback
}

export function nativeWebFetchEnabled(env = process.env, { magpieOption, pluginOptions } = {}) {
  const raw = String(env?.AGY_TUI_WEB_FETCH ?? "").trim().toLowerCase()
  if (raw === "1" || raw === "true" || raw === "on" || raw === "yes") return true
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false
  if (typeof magpieOption === "boolean") return magpieOption
  if (typeof pluginOptions?.native_web_fetch === "boolean") return pluginOptions.native_web_fetch
  if (typeof pluginOptions?.nativeWebFetch === "boolean") return pluginOptions.nativeWebFetch
  return false
}

export function nativeFetchLimits(env = process.env) {
  return {
    maxBatch: positiveInt(env?.AGY_BRIDGE_NATIVE_FETCH_MAX_URLS, NATIVE_FETCH_MAX_URLS),
    concurrency: positiveInt(env?.AGY_BRIDGE_NATIVE_FETCH_CONCURRENCY, NATIVE_FETCH_CONCURRENCY),
    maxUses: positiveInt(env?.AGY_BRIDGE_NATIVE_FETCH_MAX_USES, NATIVE_FETCH_MAX_USES),
  }
}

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

function cleanDomainList(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => typeof item === "string" && item.trim())
    .map((item) => item.trim())
}

export function buildHostedTool(tool = INTERNAL_DECLARATION, { fetchBatch = NATIVE_FETCH_MAX_URLS } = {}) {
  const type = typeof tool?.type === "string" ? tool.type : ""
  if (!/^web_fetch(?:_\d{8}|_latest)?$/.test(type) || tool?.input_schema) return null
  const name = typeof tool.name === "string" && tool.name.trim() ? tool.name.trim() : "web_fetch"
  const allowedDomains = cleanDomainList(tool.allowed_domains)
  const blockedDomains = cleanDomainList(tool.blocked_domains)
  const maxUses = Number.isInteger(tool.max_uses) && tool.max_uses > 0 ? tool.max_uses : null
  const maxContentTokens = Number.isInteger(tool.max_content_tokens) && tool.max_content_tokens > 0
    ? tool.max_content_tokens
    : null
  const batch = positiveInt(fetchBatch, NATIVE_FETCH_MAX_URLS)
  const mcpTool = {
    name,
    description:
      "Fetch readable text from http(s) web pages. " +
      "Use `url` (with optional `offset`) to read or continue a single page, `urls` to preview up to " + batch + " pages from the start in one step, " +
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
          description: "Up to " + batch + " http(s) URLs to fetch in one step from the start (offset 0 only).",
        },
        requests: {
          type: "array",
          description: "Up to " + batch + " per-URL fetch requests, each with its own `url` and optional `offset` / `max_chars`.",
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

export function matchesDomain(rawUrl, domain) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  const slash = domain.indexOf("/")
  const host = (slash < 0 ? domain : domain.slice(0, slash)).replace(/^\*\./, "").replace(/\.+$/, "").toLowerCase()
  const prefix = slash < 0 ? "" : domain.slice(slash)
  const h = parsed.hostname.replace(/\.+$/, "").toLowerCase()
  return (h === host || h.endsWith("." + host)) && (!prefix || parsed.pathname.startsWith(prefix))
}

export function domainAllowed(rawUrl, allowedDomains = [], blockedDomains = []) {
  if (allowedDomains.length && !allowedDomains.some((d) => matchesDomain(rawUrl, d))) return false
  if (blockedDomains.length && blockedDomains.some((d) => matchesDomain(rawUrl, d))) return false
  return true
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

export function isLoopbackEndpoint(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim())
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    if (parsed.username || parsed.password) return false
    return isLoopbackHost(parsed.hostname)
  } catch {
    return false
  }
}

// A literal private, loopback or special-use host is refused before Magpie
// sees the URL. A public name that resolves to a private address is still
// Magpie's CheckRedirect / errPrivateAddress check; this module never
// resolves DNS itself.
export function isPrivateHost(rawHost) {
  const h = String(rawHost || "").trim().replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase()
  if (!h) return true
  if (
    h === "localhost" ||
    h === "ip6-localhost" ||
    h === "ip6-loopback" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".home.arpa") ||
    h.endsWith(".lan") ||
    h.endsWith(".localdomain")
  ) return true

  const kind = isIP(h)
  if (!kind) return false
  if (kind === 4) {
    const [a, b, c] = h.split(".").map(Number)
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
    if (a === 198 && (b === 18 || b === 19)) return true
    if (a === 198 && b === 51 && c === 100) return true
    if (a === 203 && b === 0 && c === 113) return true
    if (a >= 224) return true
    return false
  }

  if (h.startsWith("::")) return true
  if (/^f[cd]/.test(h)) return true
  if (/^fe[89a-f]/.test(h)) return true
  if (/^ff/.test(h)) return true
  if (h.startsWith("64:ff9b:")) return true
  if (h.startsWith("100:")) return true
  if (h.startsWith("2001:0:")) return true
  if (h.startsWith("2001:2:")) return true
  if (h.startsWith("2001:10:")) return true
  if (h.startsWith("2001:20:")) return true
  if (h.startsWith("2001:30:")) return true
  if (h.startsWith("2001:db8:")) return true
  if (h.startsWith("2002:")) return true
  if (h.startsWith("3fff:")) return true
  if (h.startsWith("5f00:")) return true
  return false
}

function targetRejection(rawUrl, config) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return "invalid_input"
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "invalid_input"
  if (parsed.username || parsed.password) return "url_not_allowed"
  if (isPrivateHost(parsed.hostname)) return "url_not_allowed"
  if (!domainAllowed(rawUrl, config?.allowedDomains ?? [], config?.blockedDomains ?? [])) return "url_not_allowed"
  return null
}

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

function combineSignals(signals) {
  const list = signals.filter(Boolean)
  if (!list.length) return undefined
  if (list.length === 1) return list[0]
  const controller = new AbortController()
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}

async function readBodyLimited(res, maxBytes) {
  if (!res.body) {
    const text = await res.text()
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`MCP search response is larger than ${maxBytes} bytes`)
    }
    return text
  }
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      try {
        await reader.cancel()
      } catch {}
      throw new Error(`MCP search response is larger than ${maxBytes} bytes`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString("utf8")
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
  if (!isLoopbackEndpoint(endpoint)) {
    throw new Error("the web fetch endpoint must be a loopback http(s) URL without credentials")
  }
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": userAgent || DEFAULT_USER_AGENT,
  }
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combinedSignal = combineSignals([signal, timeoutSignal])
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
    redirect: "manual",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  })
  const raw = await readBodyLimited(res, MAX_MCP_RESPONSE_BYTES)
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
  if (Buffer.byteLength(suffix, "utf8") > maxBytes) return sliceUtf8CodePoints(s, maxBytes)
  const limit = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"))
  return sliceUtf8CodePoints(s, limit).trimEnd() + suffix
}

const MAGPIE_FETCH_HEADER_RE = /^(URL: [^\n]*\n(?:Title: [^\n]*\n)?\n)/
const MAGPIE_FETCH_FOOTER_RE = /\n\n\[(\d+) more characters: call web_fetch with offset=(\d+) to read on\]\s*$/

export function fitMagpieFetchOutput(pageText, url, reqOffset, byteBudget, toolName = "web_fetch") {
  const raw = String(pageText || "")
  if (byteBudget <= 0) return ""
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
  const longFooter = (keptRunes) => {
    const nextOffset = reqOffset + keptRunes
    const remainingRunes = Math.max(1, totalRemainingFromStart - keptRunes)
    return `\n\n[${remainingRunes} more characters: call ${toolName} with url=${JSON.stringify(url)} and offset=${nextOffset} to read on]`
  }
  const shortFooter = (keptRunes) => {
    const nextOffset = reqOffset + keptRunes
    const remainingRunes = Math.max(1, totalRemainingFromStart - keptRunes)
    return `\n\n[${remainingRunes} more characters: call ${toolName} with offset=${nextOffset} to read on]`
  }
  const compose = (prefix, footerOf) => {
    const reserve = Buffer.byteLength(prefix, "utf8") + Buffer.byteLength(footerOf(0), "utf8")
    let bodyBudget = Math.max(0, byteBudget - reserve)
    for (let i = 0; i < 6; i++) {
      const keptBody = sliceUtf8CodePoints(body, bodyBudget)
      const keptRunes = Array.from(keptBody).length
      const out = `${prefix}${keptBody}${footerOf(keptRunes)}`
      const over = Buffer.byteLength(out, "utf8") - byteBudget
      if (over <= 0) return out
      bodyBudget = Math.max(0, bodyBudget - over - 1)
    }
    return null
  }
  for (const [prefix, footerOf] of [
    [header, longFooter],
    [header, shortFooter],
    ["", longFooter],
    ["", shortFooter],
  ]) {
    const out = compose(prefix, footerOf)
    if (out != null) return out
  }
  return truncateUtf8(raw, byteBudget)
}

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
  const bodyBudget = Math.max(0, maxMcpBytes - suffixBytes)
  const combined = truncateUtf8(bodyText, bodyBudget) + suffix
  return Buffer.byteLength(combined, "utf8") <= maxMcpBytes ? combined : truncateUtf8(combined, maxMcpBytes)
}

export async function executeHostedWebFetch(config, args, {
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
  if (!isLoopbackEndpoint(resolveSearchEndpoint(env))) {
    return {
      usedDelta: 0,
      allMaxUsesRejected: false,
      mcpResult: {
        content: [{ type: "text", text: "Web fetch error: the web fetch endpoint must be a loopback http(s) URL without credentials" }],
        isError: true,
      },
    }
  }
  const extracted = extractFetchTasksInfo(args, { maxBatch: limits.maxBatch })
  if (extracted.multiUrlOffsetError) {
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

    let rejectedCode = targetRejection(item.url, config)
    if (!rejectedCode && usesLeft() <= 0) rejectedCode = "max_uses_exceeded"
    if (rejectedCode) {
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
      return { url: item.url, ok: true, text: pageText || "(empty page)" }
    } catch (err) {
      if (signal?.aborted) return { url: item.url, ok: false, text: "Fetch cancelled." }
      const code = errorCodeOf(err)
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

export const executeWebFetch = executeHostedWebFetch

export function internalTool(opts = {}) {
  const env = opts.env ?? process.env
  const limits = opts.limits ?? nativeFetchLimits(env)
  const built = buildHostedTool(INTERNAL_DECLARATION, { fetchBatch: limits.maxBatch })
  return built?.mcpTool ?? null
}

export function internalConfig(opts = {}) {
  const env = opts.env ?? process.env
  const limits = opts.limits ?? nativeFetchLimits(env)
  const built = buildHostedTool(INTERNAL_DECLARATION, { fetchBatch: limits.maxBatch })
  return built ? { ...built.config, limits } : null
}

export function internalTools(opts = {}) {
  const enabled = typeof opts.enabled === "boolean"
    ? opts.enabled
    : nativeWebFetchEnabled(opts.env ?? process.env, opts)
  if (!enabled) return []
  const tool = internalTool(opts)
  return tool ? [tool] : []
}

// toolsWithWebFetch returns the same array untouched when the tool is off or
// the conversation already declares that name. When on, it reserves the
// internal tool's budget first, so a client's large toolbox can never trim
// away the tool's description.
export function toolsWithWebFetch(tools, opts = {}) {
  const list = Array.isArray(tools) ? tools : []
  if (opts.toolChoice === "none" || opts.toolChoice?.type === "none") {
    return { tools: list, config: null, injected: false, reason: "tool_choice_none" }
  }
  const internal = internalTools(opts)
  if (!internal.length) return { tools: list, config: null, injected: false, reason: "disabled" }
  const tool = internal[0]
  if (list.some((entry) => entry?.name === tool.name)) {
    return { tools: list, config: null, injected: false, reason: "name_taken" }
  }
  const config = internalConfig(opts)
  const reserved = agyTokens(JSON.stringify(tool))
  const fitted = fitTools(list, Math.max(0, TOOL_TOKEN_BUDGET - reserved))
  const merged = fitTools([...fitted, tool])
  return { tools: merged, config, injected: true, reason: "injected" }
}

export function isWebFetchCall(name) {
  return name === WEB_FETCH_TOOL_NAME || name === WEB_FETCH_MCP_NAME
}

function batchCallName(call) {
  if (typeof call === "string") {
    try {
      const parsed = JSON.parse(call)
      if (Array.isArray(parsed) && typeof parsed[0] === "string") return parsed[0]
    } catch {}
    return call
  }
  return typeof call?.name === "string" ? call.name : ""
}

// filterWebFetchBatch removes the plugin's own MCP calls from a completed
// tool batch. It works on both identity strings from index.mjs's toolBatchOf
// and objects with a name, so the caller can filter before any pending-count or
// localAnswered bookkeeping has arrived. The input is never mutated.
export function filterWebFetchBatch(batch, { enabled = true } = {}) {
  if (!enabled || !batch || !Array.isArray(batch.calls)) return batch
  return { ...batch, calls: batch.calls.filter((call) => !isWebFetchCall(batchCallName(call))) }
}

// answerWebFetch runs one internal call and keeps the turn's use count on
// the turn context: { webFetchConfig, webFetchUses, fetchSlots, signal,
// canReadSpilled }. It returns the standard MCP result shape; the caller sends it
// back to tui-helper and deletes the pending call id.
export async function answerWebFetch(context = {}, call = {}, opts = {}) {
  const env = opts.env ?? process.env
  let config
  if (Object.hasOwn(context, "webFetchConfig")) config = context.webFetchConfig
  else if (Object.hasOwn(opts, "config")) config = opts.config
  else {
    const enabled = typeof opts.enabled === "boolean" ? opts.enabled : nativeWebFetchEnabled(env, opts)
    config = enabled ? internalConfig({ env, limits: opts.limits }) : null
  }
  if (!config) throw new Error("web fetch is not configured")
  return executeHostedWebFetch(config, call?.arguments ?? {}, {
    canReadSpilled: context.canReadSpilled === true,
    usedNow: () => context.webFetchUses ?? 0,
    onReserve: (n) => {
      context.webFetchUses = (context.webFetchUses ?? 0) + n
    },
    slots: context.fetchSlots,
    signal: context.signal,
    env,
    fetchImpl: opts.fetchImpl,
    userAgent: opts.userAgent,
  })
}
