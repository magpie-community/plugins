// The settings a tunnel and a route can carry, their defaults, and the shape
// cloudflared's configuration file expects. The page renders its forms from
// `schemaForPage()`; the server validates with the same definitions.
import { normalizeHostname, normalizePath, normalizeService, HttpError, isPort } from "./util.mjs"

const DURATION = /^(?:0|(?:\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h))+)$/

function field(key, type, def, en, zh, extra = {}) {
  return { key, type, default: def, label: { en, zh }, ...extra }
}

export const RUN_FIELDS = [
  field("protocol", "enum", "auto", "Protocol", "连接协议", {
    values: [
      { value: "auto", label: "Auto (QUIC, fall back to HTTP/2)" },
      { value: "quic", label: "QUIC" },
      { value: "http2", label: "HTTP/2" }
    ],
    group: "network",
    help: { en: "How cloudflared reaches Cloudflare's edge.", zh: "cloudflared 连接 Cloudflare 边缘的方式。" }
  }),
  field("region", "enum", "", "Region", "区域", {
    values: [
      { value: "", label: "Global" },
      { value: "us", label: "United States (us)" }
    ],
    group: "network"
  }),
  field("edgeIpVersion", "enum", "4", "Edge IP version", "边缘 IP 版本", {
    values: [
      { value: "4", label: "IPv4" },
      { value: "6", label: "IPv6" },
      { value: "auto", label: "Auto" }
    ],
    group: "network"
  }),
  field("edgeBindAddress", "string", "", "Edge bind address", "边缘绑定地址", {
    placeholder: "192.168.1.20",
    group: "network",
    help: { en: "Source IP used for the connection to Cloudflare's edge.", zh: "连接 Cloudflare 边缘时使用的本机源 IP。" }
  }),
  field("retries", "int", 5, "Retries", "重试次数", { min: 0, max: 100, group: "network" }),
  field("gracePeriod", "duration", "30s", "Grace period", "优雅退出时间", { group: "network", advanced: true }),
  field("loglevel", "enum", "info", "Log level", "日志级别", {
    values: [
      { value: "debug", label: "debug" },
      { value: "info", label: "info" },
      { value: "warn", label: "warn" },
      { value: "error", label: "error" },
      { value: "fatal", label: "fatal" }
    ],
    group: "logs"
  }),
  field("metrics", "string", "", "Metrics address", "指标地址", {
    placeholder: "127.0.0.1:20241",
    group: "logs",
    help: { en: "Prometheus metrics endpoint, host:port.", zh: "Prometheus 指标端点，host:port。" }
  }),
  field("noAutoupdate", "bool", true, "No auto-update", "禁用自动更新", { group: "logs", advanced: true }),
  field("autoupdateFreq", "duration", "", "Auto-update interval", "自动更新间隔", { group: "logs", advanced: true }),
  field("postQuantum", "bool", false, "Post-quantum only", "仅后量子", {
    group: "network",
    advanced: true,
    help: { en: "QUIC only; no fallback to non-post-quantum key agreement.", zh: "仅 QUIC；不回退到非后量子密钥协商。" }
  }),
  field("disablePathNormalization", "bool", true, "Disable path normalization", "禁用路径规范化", {
    group: "advanced",
    advanced: true,
    help: { en: "Set false on cloudflared 2026.10+ to normalize paths before ingress matching.", zh: "在 cloudflared 2026.10+ 上设为 false 可在入口匹配前规范化路径。" }
  }),
  field("dnsResolverAddrs", "list", [], "DNS resolvers", "DNS 解析器", {
    placeholder: "1.1.1.1:53",
    group: "advanced",
    advanced: true
  }),
  field("tags", "map", {}, "Tags", "标签", { group: "advanced", advanced: true }),
  field("output", "enum", "default", "Log output", "日志输出", {
    values: [
      { value: "default", label: "Text" },
      { value: "json", label: "JSON" }
    ],
    group: "logs",
    advanced: true
  }),
  field("logfile", "path", "", "Log file", "日志文件", { group: "logs", advanced: true }),
  field("logDirectory", "path", "", "Log directory", "日志目录", { group: "logs", advanced: true }),
  field("origincert", "path", "", "Origin certificate", "源证书", { group: "advanced", advanced: true })
]

export const ORIGIN_FIELDS = [
  field("connectTimeout", "duration", "30s", "Connect timeout", "连接超时", { group: "connection" }),
  field("tlsTimeout", "duration", "10s", "TLS timeout", "TLS 超时", { group: "tls" }),
  field("tcpKeepAlive", "duration", "30s", "TCP keep-alive", "TCP 保活", { group: "connection" }),
  field("noHappyEyeballs", "bool", false, "No Happy Eyeballs", "禁用 Happy Eyeballs", { group: "connection" }),
  field("keepAliveConnections", "int", 100, "Keep-alive connections", "保活连接数", { min: 0, max: 100000, group: "connection" }),
  field("keepAliveTimeout", "duration", "1m30s", "Idle connection timeout", "空闲连接超时", { group: "connection" }),
  field("httpHostHeader", "string", "", "HTTP Host header", "HTTP Host 头", { placeholder: "app.internal", group: "http" }),
  field("originServerName", "string", "", "Origin server name", "源服务器名称", { placeholder: "origin.example.com", group: "tls" }),
  field("matchSNItoHost", "bool", false, "Match SNI to Host", "SNI 与 Host 一致", { group: "tls", advanced: true }),
  field("caPool", "path", "", "CA pool", "CA 证书池", { group: "tls", advanced: true }),
  field("noTLSVerify", "bool", false, "Disable TLS verification", "禁用 TLS 校验", { group: "tls", advanced: true }),
  field("http2Origin", "bool", false, "HTTP/2 to origin", "到源站使用 HTTP/2", { group: "http", advanced: true }),
  field("disableChunkedEncoding", "bool", false, "Disable chunked encoding", "禁用分块编码", { group: "http", advanced: true }),
  field("proxyType", "enum", "", "Proxy type", "代理类型", {
    values: [
      { value: "", label: "None" },
      { value: "socks", label: "SOCKS5" }
    ],
    group: "connection",
    advanced: true
  }),
  field("proxyAddress", "string", "127.0.0.1", "Proxy listen address", "代理监听地址", { group: "connection", advanced: true }),
  field("proxyPort", "int", 0, "Proxy listen port", "代理监听端口", { min: 0, max: 65535, group: "connection", advanced: true }),
  field("accessRequired", "bool", false, "Validate Access JWT", "校验 Access JWT", { group: "access", advanced: true }),
  field("accessTeamName", "string", "", "Access team name", "Access 团队名", { placeholder: "my-team", group: "access", advanced: true }),
  field("accessAudTags", "list", [], "Access audience tags", "Access 受众标签", { group: "access", advanced: true })
]

export const SERVICE_TYPES = [
  { value: "http", label: "HTTP" },
  { value: "https", label: "HTTPS" },
  { value: "tcp", label: "TCP" },
  { value: "ssh", label: "SSH" },
  { value: "rdp", label: "RDP" },
  { value: "unix", label: "Unix socket" },
  { value: "hello_world", label: "Hello World" },
  { value: "http_status", label: "HTTP status" }
]

export const DEFAULT_RUN = Object.fromEntries(RUN_FIELDS.map((f) => [f.key, f.default]))
export const DEFAULT_ORIGIN = Object.fromEntries(ORIGIN_FIELDS.map((f) => [f.key, f.default]))

function clone(v) {
  return typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v))
}

export function defaultsRun() {
  return clone(DEFAULT_RUN)
}

export function defaultsOrigin() {
  return clone(DEFAULT_ORIGIN)
}

function asList(v, key) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
  if (typeof v === "string") {
    return v
      .split(/[\n,，]+/)
      .map((x) => x.trim())
      .filter(Boolean)
  }
  throw new HttpError(400, `${key} must be a list`, { field: key })
}

function asMap(v, key) {
  if (v == null) return {}
  if (Array.isArray(v)) {
    const out = {}
    for (const item of v) {
      const s = String(item)
      const i = s.indexOf("=")
      if (i <= 0) throw new HttpError(400, `${key} must be key=value pairs`, { field: key })
      out[s.slice(0, i).trim()] = s.slice(i + 1).trim()
    }
    return out
  }
  if (typeof v === "object") {
    const out = {}
    for (const [k, val] of Object.entries(v)) {
      if (!k.trim()) throw new HttpError(400, `${key} has an empty key`, { field: key })
      out[String(k).trim()] = String(val ?? "").trim()
    }
    return out
  }
  throw new HttpError(400, `${key} must be an object of key=value`, { field: key })
}

function coerce(f, value) {
  if (value === undefined) return clone(f.default)
  const fail = (why) => {
    throw new HttpError(400, `${f.key}: ${why}`, { field: f.key })
  }
  switch (f.type) {
    case "bool":
      if (typeof value === "boolean") return value
      if (value === "true" || value === 1 || value === "1") return true
      if (value === "false" || value === 0 || value === "0") return false
      return fail("must be true or false")
    case "int": {
      const n = Number(value)
      if (!Number.isInteger(n)) fail("must be a whole number")
      if (f.min !== undefined && n < f.min) fail(`must be at least ${f.min}`)
      if (f.max !== undefined && n > f.max) fail(`must be at most ${f.max}`)
      return n
    }
    case "enum": {
      const s = String(value)
      if (!f.values.some((x) => x.value === s)) fail("is not one of the allowed values")
      return s
    }
    case "duration": {
      const s = String(value ?? "").trim()
      if (!s) return ""
      if (!DURATION.test(s)) fail("must be a Go duration such as 30s, 1m30s or 2h")
      return s
    }
    case "list":
      return asList(value, f.key)
    case "map":
      return asMap(value, f.key)
    case "path": {
      const s = String(value ?? "").trim()
      if (s.includes("\0")) fail("contains a null byte")
      return s
    }
    case "string":
    default: {
      const s = String(value ?? "").trim()
      if (s.length > 2048) fail("is too long")
      return s
    }
  }
}

function pick(fields, input, label) {
  if (input != null && (typeof input !== "object" || Array.isArray(input))) {
    throw new HttpError(400, `${label} must be an object`)
  }
  const src = input || {}
  const out = {}
  for (const f of fields) out[f.key] = coerce(f, src[f.key])
  // A few values have a shape of their own.
  if (out.metrics && !/^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9._-]+):\d{1,5}$/.test(out.metrics)) {
    throw new HttpError(400, "metrics must be host:port", { field: "metrics" })
  }
  if (out.proxyPort && !isPort(out.proxyPort)) {
    throw new HttpError(400, "proxyPort must be a TCP port", { field: "proxyPort" })
  }
  if (out.accessRequired && out.accessTeamName && /[^a-zA-Z0-9-]/.test(out.accessTeamName)) {
    throw new HttpError(400, "the Access team name has characters it cannot have", { field: "accessTeamName" })
  }
  return out
}

export function validateRun(input) {
  return pick(RUN_FIELDS, input, "run settings")
}

export function validateOrigin(input) {
  return pick(ORIGIN_FIELDS, input, "origin settings")
}

export function validateRouteInput(input, { custom = true } = {}) {
  if (!input || typeof input !== "object") throw new HttpError(400, "the route is empty")
  const hostname = normalizeHostname(input.hostname)
  const path = normalizePath(input.path)
  const service = normalizeService(input.service)
  return {
    hostname,
    path,
    service,
    originRequest: validateOrigin(input.originRequest)
  }
}

// The originRequest block as cloudflared's YAML wants it: only what the user
// changed from the defaults, with access nested.
export function originToConfig(origin) {
  const o = { ...defaultsOrigin(), ...(origin || {}) }
  const out = {}
  for (const f of ORIGIN_FIELDS) {
    if (f.key.startsWith("access")) continue
    if (JSON.stringify(o[f.key]) !== JSON.stringify(f.default)) out[f.key] = o[f.key]
  }
  const access = {}
  if (o.accessRequired) access.required = true
  if (o.accessTeamName) access.teamName = o.accessTeamName
  if (Array.isArray(o.accessAudTags) && o.accessAudTags.length) access.audTag = o.accessAudTags
  if (Object.keys(access).length) out.access = access
  return out
}

export function originSummary(origin) {
  const o = originToConfig(origin)
  return Object.keys(o).length ? o : null
}

export function runToArgs(run) {
  const r = { ...defaultsRun(), ...(run || {}) }
  const args = []
  if (r.noAutoupdate) args.push("--no-autoupdate")
  else if (r.autoupdateFreq) args.push("--autoupdate-freq", r.autoupdateFreq)
  if (r.protocol && r.protocol !== "auto") args.push("--protocol", r.protocol)
  if (r.region) args.push("--region", r.region)
  if (r.edgeIpVersion && r.edgeIpVersion !== "4") args.push("--edge-ip-version", r.edgeIpVersion)
  if (r.edgeBindAddress) args.push("--edge-bind-address", r.edgeBindAddress)
  if (r.retries !== 5) args.push("--retries", String(r.retries))
  if (r.gracePeriod && r.gracePeriod !== "30s") args.push("--grace-period", r.gracePeriod)
  if (r.loglevel && r.loglevel !== "info") args.push("--loglevel", r.loglevel)
  if (r.metrics) args.push("--metrics", r.metrics)
  if (r.postQuantum) args.push("--post-quantum")
  if (r.disablePathNormalization === false) args.push("--disable-path-normalization=false")
  for (const a of r.dnsResolverAddrs || []) args.push("--dns-resolver-addrs", a)
  for (const [k, v] of Object.entries(r.tags || {})) args.push("--tag", `${k}=${v}`)
  if (r.output && r.output !== "default") args.push("--output", r.output)
  if (r.logfile) args.push("--logfile", r.logfile)
  if (r.logDirectory) args.push("--log-directory", r.logDirectory)
  if (r.origincert) args.push("--origincert", r.origincert)
  return args
}

export function schemaForPage() {
  return {
    run: RUN_FIELDS,
    origin: ORIGIN_FIELDS,
    services: SERVICE_TYPES,
    defaults: { run: defaultsRun(), origin: defaultsOrigin() }
  }
}
