// 页面插件的宿主服务：从本机网关读取额度，只在 loopback 上提供页面和 JSON。
// 页面通过每次启动生成的 token 读取 /api/data；服务端同时检查 Host。
// 本服务只调用 Magpie 网关，不读取登录凭据，也不联系供应商。
import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, sep } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE_DIR = join(HERE, "page")
const DEFAULT_PORT = 3518
const TOKEN_HEADER = "x-page-token"
const TOKEN_PLACEHOLDER = "__MAGPIE_QUOTA_EXPIRY_KEY__"

// 和 magpie quota 一样：一分钟内查过的读数由网关直接给出，不会重复打厂商。
// 页面上的「刷新」会带 refresh=1，跳过这层缓存。
const REFRESH_MS = 60_000
const REQUEST_TIMEOUT_MS = 15_000

const FALLBACK_PROVIDERS = {
  "trae-cn": { name: "Trae CN", icon: "assets/trae.svg", whiteIcon: true },
  "trae-global": { name: "Trae Global", icon: "assets/trae.svg", whiteIcon: true },
  "workbuddy": { name: "WorkBuddy", icon: "assets/workbuddy.png" },
  "workbuddy-ai": { name: "WorkBuddy AI", icon: "assets/workbuddy.png" },
  "sensenova-token-plan": { name: "商汤日日新", icon: "assets/sensenova.png" },
  "agnes": { name: "Agnes", icon: "assets/agnes.png" },
  "agnes-cn": { name: "Agnes 中国站", icon: "assets/agnes.png" },
}

const str = (v) => (typeof v === "string" ? v : "")
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null)

function magpieConfigDirs() {
  const dirs = []
  if (process.env.MAGPIE_CONFIG_HOME) dirs.push(process.env.MAGPIE_CONFIG_HOME)
  if (process.env.XDG_CONFIG_HOME) dirs.push(join(process.env.XDG_CONFIG_HOME, "magpie"))
  dirs.push(join(homedir(), ".config", "magpie"))
  if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, "magpie"))
  return [...new Set(dirs)]
}

async function providerInfoMap() {
  const paths = magpieConfigDirs().map((dir) => join(dir, "plugin-providers.json"))
  const providers = []
  for (const path of paths) {
    try {
      const value = JSON.parse(await readFile(path, "utf8"))
      if (Array.isArray(value)) providers.push(...value)
    } catch {
      // Provider metadata is optional.
    }
  }
  const byId = new Map()
  for (const provider of providers) {
    if (!provider?.id || byId.has(provider.id)) continue
    byId.set(provider.id, {
      name: str(provider.name) || str(provider.id),
      icon: str(provider.icon),
    })
  }

  for (const [id, current] of byId) {
    const fallback = FALLBACK_PROVIDERS[id]
    const icon = (await dataUri(current.icon, fallback)) || (await dataUri(fallback?.icon, fallback))
    byId.set(id, { name: str(fallback?.name) || str(current.name), icon })
  }
  for (const [id, fallback] of Object.entries(FALLBACK_PROVIDERS)) {
    if (byId.has(id)) continue
    byId.set(id, { name: str(fallback.name), icon: await dataUri(fallback.icon, fallback) })
  }
  return byId
}

const ICON_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
}

const DATA_URI_LIMIT = 2 * 1024 * 1024

function normalizeIconPath(value) {
  if (!value || !value.startsWith("assets/")) return ""
  const path = join(HERE, value)
  return path.startsWith(join(HERE, "assets") + sep) ? path : ""
}

async function dataUri(value, options = {}) {
  if (!value) return ""
  if (value.startsWith("data:image/")) {
    return value.length <= DATA_URI_LIMIT ? value : ""
  }
  const path = normalizeIconPath(value)
  if (!path) return ""
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase()
  const mime = ICON_MIME[ext]
  if (!mime) return ""
  try {
    const bytes = await readFile(path)
    if (ext === ".svg" && options.whiteIcon) {
      const svg = bytes.toString("utf8").replace(/currentColor/g, "#ffffff")
      const base64 = Buffer.from(svg).toString("base64")
      return base64.length <= DATA_URI_LIMIT ? `data:${mime};base64,${base64}` : ""
    }
    const base64 = bytes.toString("base64")
    return base64.length <= DATA_URI_LIMIT ? `data:${mime};base64,${base64}` : ""
  } catch {
    return ""
  }
}

function iso(v) {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

// magpie 通过 MAGPIE_ADDR 告诉插件宿主网关的 loopback 地址
// （hostEnv/hostAddr），没给时退回默认端口。
function gatewayBase() {
  const addr = (process.env.MAGPIE_ADDR || "").trim()
  if (/^https?:\/\//.test(addr)) return addr.replace(/\/+$/, "")
  const hostPort = (addr || "127.0.0.1:3425").replace(/^0\.0\.0\.0:/, "127.0.0.1:")
  return "http://" + hostPort
}

function slimWindow(w) {
  return {
    name: str(w?.name),
    used: num(w?.used),
    remaining: num(w?.remaining),
    resetsAt: iso(w?.resetsAt),
    runsOutAt: iso(w?.runsOutAt),
    runsOut: num(w?.runsOut),
    outlasts: num(w?.outlasts),
    balance: num(w?.balance),
    balanceText: str(w?.balanceText),
    unit: str(w?.unit),
    display: str(w?.display),
    amount: num(w?.amount),
    limit: num(w?.limit),
    unlimited: w?.unlimited === true,
    text: w?.text === true,
    aside: w?.aside === true,
    credits: w?.credits === true,
    free: w?.free === true,
  }
}

// 只留下页面要用的字段：不把整份报告（含请求、计费细节）交给页面。
function slimQuota(q) {
  return {
    provider: str(q?.provider),
    name: str(q?.name),
    kind: str(q?.kind),
    plan: str(q?.plan),
    user: str(q?.user),
    alias: str(q?.alias),
    seat: str(q?.seat),
    from: str(q?.from),
    until: iso(q?.until),
    renew: str(q?.renew),
    readAt: iso(q?.readAt || q?.asOf),
    error: str(q?.error || q?.readError),
    windows: Array.isArray(q?.windows) ? q.windows.map(slimWindow) : [],
  }
}

function decorateAccounts(accounts, providers) {
  for (const account of accounts) {
    const info = providers.get(account.provider)
    if (!info) continue
    if (info.name) account.providerName = info.name
    if (info.icon) account.providerIcon = info.icon
  }
  return accounts
}

async function readQuotas(base) {
  const url = base + "/v1/magpie/quotas"
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`GET /v1/magpie/quotas 返回 ${res.status}`)
  const body = await res.json()
  const list = Array.isArray(body?.data) ? body.data : []
  return list.map(slimQuota)
}

let lastAccounts = null
let snapshot = null
let snapshotAt = 0
let snapshotPromise = null

async function collectSnapshot(force = false) {
  if (!force && snapshot && Date.now() - snapshotAt < REFRESH_MS) return snapshot
  if (snapshotPromise) return snapshotPromise
  snapshotPromise = (async () => {
    let error = null
    try {
      const [accounts, providers] = await Promise.all([readQuotas(gatewayBase()), providerInfoMap()])
      lastAccounts = decorateAccounts(accounts, providers)
    } catch (e) {
      error = String(e?.message || e)
    }
    snapshot = {
      generatedAt: new Date().toISOString(),
      error,
      accounts: lastAccounts,
    }
    snapshotAt = Date.now()
    return snapshot
  })().finally(() => {
    snapshotPromise = null
  })
  return snapshotPromise
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
}

function allowedHostname(value, extra = new Set()) {
  try {
    const host = new URL(`http://${value}`).hostname.replace(/^\[|\]$/g, "").toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || extra.has(host)
  } catch {
    return false
  }
}

function configuredHosts() {
  const out = new Set()
  for (const value of [process.env.ALLOWED_HOSTS, process.env.MAGPIE_WEB_URL]) {
    for (const part of String(value || "").split(",")) {
      const raw = part.trim()
      if (!raw) continue
      try {
        const host = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`).hostname
        out.add(host.replace(/^\[|\]$/g, "").toLowerCase())
      } catch {
        // Ignore malformed host configuration.
      }
    }
  }
  return out
}

function sameToken(given, expected) {
  const a = Buffer.from(String(given || ""))
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  })
  res.end(body)
}

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors * wails:",
].join("; ")

export async function startServer(options = {}) {
  const requested = Number(options.port)
  const port = Number.isInteger(requested) && requested >= 0 && requested <= 65535 ? requested : DEFAULT_PORT
  const token = randomBytes(32).toString("hex")
  const extraHosts = configuredHosts()
  const server = createServer(async (req, res) => {
    if (!allowedHostname(req.headers.host || "", extraHosts)) {
      return send(res, 403, "text/plain; charset=utf-8", "loopback hosts only")
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return send(res, 405, "text/plain; charset=utf-8", "method not allowed")
    }

    const url = new URL(req.url || "/", "http://127.0.0.1")
    const path = url.pathname
    if (path === "/api/data") {
      if (!sameToken(req.headers[TOKEN_HEADER], token)) {
        return send(res, 401, "application/json; charset=utf-8", JSON.stringify({ error: "unauthorized" }))
      }
      try {
        const data = await collectSnapshot(url.searchParams.get("refresh") === "1")
        return send(res, 200, "application/json; charset=utf-8", JSON.stringify(data))
      } catch (e) {
        return send(res, 500, "application/json; charset=utf-8", JSON.stringify({ error: String(e?.message || e) }))
      }
    }

    const file = path === "/" || path === "/index.html"
      ? "index.html"
      : path === "/app.js"
        ? "app.js"
        : path === "/style.css"
          ? "style.css"
          : path === "/icon.svg"
            ? "icon.svg"
            : ""
    if (!file) return send(res, 404, "text/plain; charset=utf-8", "not found")
    try {
      let body = await readFile(join(PAGE_DIR, file))
      if (file === "index.html") body = Buffer.from(body.toString("utf8").replaceAll(TOKEN_PLACEHOLDER, token))
      return send(res, 200, MIME[file.slice(file.lastIndexOf("."))], body, {
        "Content-Security-Policy": PAGE_CSP,
      })
    } catch {
      return send(res, 500, "text/plain; charset=utf-8", "page unavailable")
    }
  })

  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const actualPort = server.address().port
  return {
    port: actualPort,
    close: () => new Promise((resolve, reject) => server.close((e) => e ? reject(e) : resolve())),
  }
}
