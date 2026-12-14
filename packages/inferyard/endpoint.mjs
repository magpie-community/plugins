import { lstatSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

export const ENDPOINT_ENV_VAR = "INFERYARD_STUDIO_MCP_ENDPOINT"
export const STUDIO_DIR_NAME = "InferYard Studio"
export const ENDPOINT_FILE_NAME = "mcp-endpoint.json"
const MAX_ENDPOINT_BYTES = 1024 * 1024
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", "[::]"])

function pathApiFor(platform) {
  if (platform === process.platform) return path
  return platform === "win32" ? path.win32 : path.posix
}

function expandTilde(raw, homeDir, pathApi) {
  if (raw === "~") return homeDir
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return pathApi.join(homeDir, raw.slice(2))
  }
  return raw
}

// Resolve InferYard Studio's mcp-endpoint.json path using the same precedence
// and OS config directory rules as Studio's Go os.UserConfigDir() + ResolveEndpointPath.
export function resolveEndpointPath(
  explicitPath = "",
  { env = process.env, platform = process.platform, homeDir = homedir() } = {},
) {
  const pathApi = pathApiFor(platform)
  const explicit = typeof explicitPath === "string" ? explicitPath.trim() : ""
  if (explicit) {
    return pathApi.resolve(expandTilde(explicit, homeDir, pathApi))
  }
  const envPath = typeof env?.[ENDPOINT_ENV_VAR] === "string" ? env[ENDPOINT_ENV_VAR].trim() : ""
  if (envPath) {
    return pathApi.resolve(expandTilde(envPath, homeDir, pathApi))
  }
  if (platform === "darwin") {
    return pathApi.join(homeDir, "Library", "Application Support", STUDIO_DIR_NAME, ENDPOINT_FILE_NAME)
  }
  if (platform === "win32") {
    const appData =
      typeof env?.APPDATA === "string" && env.APPDATA.trim()
        ? env.APPDATA.trim()
        : pathApi.join(homeDir, "AppData", "Roaming")
    return pathApi.join(appData, STUDIO_DIR_NAME, ENDPOINT_FILE_NAME)
  }
  const xdg =
    typeof env?.XDG_CONFIG_HOME === "string" && env.XDG_CONFIG_HOME.trim()
      ? env.XDG_CONFIG_HOME.trim()
      : pathApi.join(homeDir, ".config")
  return pathApi.join(xdg, STUDIO_DIR_NAME, ENDPOINT_FILE_NAME)
}

function hasAuthorityAtSign(raw) {
  const schemeEnd = raw.indexOf("://")
  if (schemeEnd === -1) return false
  const rest = raw.slice(schemeEnd + 3)
  const slash = rest.search(/[/?#]/)
  const authority = slash === -1 ? rest : rest.slice(0, slash)
  return authority.includes("@")
}

// Validate an http: loopback URL. Rejects non-http schemes, embedded userinfo,
// query/fragment, and non-loopback hosts. When allowWildcard is true (for local
// services bound with lan_access), rewrites 0.0.0.0 / [::] to 127.0.0.1.
export function validateLoopbackHttpUrl(rawUrl, { allowWildcard = false } = {}) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : ""
  if (!trimmed) {
    throw Object.assign(new Error("InferYard endpoint URL is empty."), { code: "invalid_url" })
  }
  if (hasAuthorityAtSign(trimmed)) {
    throw Object.assign(new Error("InferYard endpoint URL must not include embedded credentials."), {
      code: "invalid_url",
    })
  }
  let url
  try {
    url = new URL(trimmed)
  } catch {
    throw Object.assign(new Error("InferYard endpoint URL is malformed."), { code: "invalid_url" })
  }
  if (url.protocol !== "http:" || !url.host || url.port === "0" || url.username || url.password || url.search || url.hash) {
    throw Object.assign(new Error("InferYard endpoint URL must be a plain http:// loopback URL."), {
      code: "invalid_url",
    })
  }
  const host = url.hostname.toLowerCase()
  if (allowWildcard && WILDCARD_HOSTS.has(host)) {
    url.hostname = "127.0.0.1"
  }
  const normalizedHost = url.hostname.toLowerCase()
  if (!LOOPBACK_HOSTS.has(normalizedHost)) {
    throw Object.assign(new Error(`Refusing non-loopback InferYard host: ${url.hostname}`), {
      code: "non_loopback_url",
    })
  }
  return url
}

// Normalize a local or tunneled service endpoint URL to a loopback http://.../v1 base URL.
export function normalizeServiceBaseUrl(rawUrl, { allowWildcard = false } = {}) {
  const url = validateLoopbackHttpUrl(rawUrl, { allowWildcard })
  const cleanPath = url.pathname.replace(/\/+$/, "")
  if (!cleanPath) {
    url.pathname = "/v1"
  } else if (!cleanPath.endsWith("/v1")) {
    url.pathname = `${cleanPath}/v1`
  } else {
    url.pathname = cleanPath
  }
  const port = url.port ? Number(url.port) : 80
  return {
    baseURL: url.toString().replace(/\/+$/, ""),
    port,
  }
}

// Read and validate InferYard Studio's mcp-endpoint.json without following symlinks
// and without creating any directories or files.
export function readEndpointRecord(explicitPath = "", options = {}) {
  const filePath = resolveEndpointPath(explicitPath, options)
  let stat
  try {
    stat = lstatSync(filePath)
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw Object.assign(
        new Error(
          `InferYard Studio is not running (endpoint file not found: ${filePath}). Launch InferYard Studio v0.0.55+ and retry.`,
        ),
        { code: "studio_not_running", filePath },
      )
    }
    throw Object.assign(
      new Error(`Cannot access InferYard MCP endpoint file (${filePath}): ${error?.code || error?.message || "I/O error"}`),
      { code: "endpoint_unreadable", filePath },
    )
  }
  if (stat.isSymbolicLink()) {
    throw Object.assign(new Error(`Refusing to read InferYard MCP endpoint symlink: ${filePath}`), {
      code: "symlink_rejected",
      filePath,
    })
  }
  if (!stat.isFile()) {
    throw Object.assign(new Error(`Refusing to read non-regular InferYard MCP endpoint file: ${filePath}`), {
      code: "not_regular_file",
      filePath,
    })
  }
  if (stat.size > MAX_ENDPOINT_BYTES) {
    throw Object.assign(new Error(`InferYard MCP endpoint file exceeds size limit: ${filePath}`), {
      code: "invalid_endpoint",
      filePath,
    })
  }
  let raw
  try {
    raw = readFileSync(filePath, "utf8")
  } catch (error) {
    throw Object.assign(
      new Error(`Cannot read InferYard MCP endpoint file (${filePath}): ${error?.code || error?.message || "I/O error"}`),
      { code: "endpoint_unreadable", filePath },
    )
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw Object.assign(new Error(`InferYard MCP endpoint file contains invalid JSON: ${filePath}`), {
      code: "invalid_endpoint",
      filePath,
    })
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(new Error(`InferYard MCP endpoint file must be a JSON object: ${filePath}`), {
      code: "invalid_endpoint",
      filePath,
    })
  }
  const rawUrl = typeof parsed.url === "string" ? parsed.url.trim() : ""
  const token = typeof parsed.token === "string" ? parsed.token.trim() : ""
  if (!rawUrl || !token) {
    throw Object.assign(new Error(`InferYard MCP endpoint file is missing url or token: ${filePath}`), {
      code: "invalid_endpoint",
      filePath,
    })
  }
  const validated = validateLoopbackHttpUrl(rawUrl, { allowWildcard: false })
  return {
    path: filePath,
    url: validated.href,
    token,
    version: typeof parsed.version === "string" ? parsed.version.trim() : "",
    pid: Number.isInteger(parsed.pid) ? parsed.pid : 0,
    configDir: typeof parsed.config_dir === "string" ? parsed.config_dir.trim() : "",
    startedAt: typeof parsed.started_at === "string" ? parsed.started_at.trim() : "",
  }
}
