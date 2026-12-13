// 页面插件的宿主服务：从本机网关读取额度，只在 loopback 上提供页面和 JSON。
// 页面通过每次启动生成的 token 读取 /api/data；服务端同时检查 Host。
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE_DIR = join(HERE, "page")
const DEFAULT_PORT = 3518
const TOKEN_HEADER = "x-page-token"
const TOKEN_PLACEHOLDER = "__MAGPIE_QUOTA_EXPIRY_KEY__"

// 和 magpie quota 一样：一分钟内查过的读数由网关直接给出，不会重复打厂商
const REFRESH_MS = 60_000
const REQUEST_TIMEOUT_MS = 15_000
const TRAE_USAGE_URL = "https://api.trae.cn/trae/api/v2/pay/ide_user_ent_usage"
const TRAE_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8"
const TRAE_CLIENT_VERSION = "0.1.69"
const TRAE_CLIENT_VERSION_CODE = "20260917"
const TRAE_DEVICE_BRAND = "ASUS TUF Gaming A15 FA507RM_FA507RM"
const WORKBUDDY_PACKAGE = "@magpie-community/opencode-workbuddy-auth"

const FALLBACK_PROVIDERS = {
  "trae-cn": { name: "Trae CN", icon: "assets/trae.svg", whiteIcon: true },
  "trae-global": { name: "Trae Global", icon: "assets/trae.svg", whiteIcon: true },
  "workbuddy": { name: "WorkBuddy", icon: "assets/workbuddy.png" },
  "workbuddy-ai": { name: "WorkBuddy AI", icon: "assets/workbuddy-ai.png" },
  "sensenova-token-plan": { name: "商汤日日新", icon: "assets/sensenova.png" },
  "agnes": { name: "Agnes", icon: "assets/agnes.png" },
  "agnes-cn": { name: "Agnes 中国站", icon: "assets/agnes.png" },
}

const str = (v) => (typeof v === "string" ? v : "")
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null)

// Trae 的信用窗口同一条 `runsOutAt` 只汇报最早一笔；客户端的用量明细里
// 还能看到最近几笔。把原始响应里的包列表压成页面要用的批次。
function traExpiringBatches(q) {
  const packs = q?.user_entitlement_pack_list
  if (!Array.isArray(packs)) return []
  const now = Date.now()
  const rows = []
  for (const p of packs) {
    const info = p?.entitlement_base_info
    const limit = num(info?.quota?.credits_limit)
    const used = num(p?.usage?.credits_amount) ?? 0
    const end = num(info?.end_time)
    if (!limit || limit < 0 || !end || end * 1000 <= now || used >= limit) continue
    rows.push({
      name: str(p?.display_desc || info?.display_desc || "Trae credits"),
      at: new Date(end * 1000).toISOString(),
      amount: Math.round((limit - used) * 100) / 100,
      unit: "credits",
    })
  }
  return rows.sort((a, b) => a.at.localeCompare(b.at))
}

// Magpie's Trae plugin keeps the signed-in account in plugin-auth.json. The
// gateway's quota card only carries the earliest batch, so this reads the
// same credits page as the Trae client for the three batches it lists.
function magpieConfigDirs() {
  const dirs = []
  if (process.env.MAGPIE_CONFIG_HOME) dirs.push(process.env.MAGPIE_CONFIG_HOME)
  if (process.env.XDG_CONFIG_HOME) dirs.push(join(process.env.XDG_CONFIG_HOME, "magpie"))
  dirs.push(join(homedir(), ".config", "magpie"))
  if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, "magpie"))
  return [...new Set(dirs)]
}

function traeAuthPaths() {
  const paths = magpieConfigDirs().map((dir) => join(dir, "plugin-auth.json"))
  return [...new Set(paths)]
}

async function readProviderAuth(...providers) {
  for (const path of traeAuthPaths()) {
    try {
      const auths = JSON.parse(await readFile(path, "utf8"))
      for (const provider of providers) {
        if (auths?.[provider]?.access) return { provider, auth: auths[provider] }
      }
    } catch {
      // another location may hold the current Magpie config
    }
  }
  return null
}

async function readTraeAuth() {
  return (await readProviderAuth("trae-cn"))?.auth ?? null
}

async function readTraeExpiringSoon() {
  const auth = await readTraeAuth()
  if (!auth?.access) return []
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    Authorization: `Cloud-IDE-JWT ${auth.access}`,
    "X-Cloudide-Token": auth.access,
    "x-ide-token": auth.access,
    "x-uid": str(auth.uid),
    "x-app-id": TRAE_APP_ID,
    "x-device-id": str(auth.deviceId),
    "x-machine-id": str(auth.machineId),
    "x-request-id": randomUUID(),
    "x-app-version": TRAE_CLIENT_VERSION,
    "x-app-version-code": TRAE_CLIENT_VERSION_CODE,
    "x-ide-version": TRAE_CLIENT_VERSION,
    "x-ide-version-code": TRAE_CLIENT_VERSION_CODE,
    "x-ide-version-type": "stable",
    "x-device-cpu": "AMD",
    "x-device-brand": TRAE_DEVICE_BRAND,
    "x-device-type": "windows",
    "x-os-version": "Windows 10",
  }
  const res = await fetch(TRAE_USAGE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ require_usage: true, req_source: 0 }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) return []
  return traExpiringBatches(await res.json())
}

let workbuddyHelpersPromise = null

async function loadWorkBuddyHelpers() {
  if (!workbuddyHelpersPromise) {
    workbuddyHelpersPromise = (async () => {
      const paths = []
      try {
        paths.push(new URL("./index.mjs", import.meta.resolve(WORKBUDDY_PACKAGE)).href)
      } catch {
        // the dashboard plugin may be run outside Magpie's plugin tree
      }
      for (const dir of magpieConfigDirs()) {
        paths.push(pathToFileURL(join(dir, "plugins", "node_modules", "@magpie-community", "opencode-workbuddy-auth", "index.mjs")).href)
      }
      for (const path of new Set(paths)) {
        try {
          const plugin = await import(path)
          if (plugin?._internal) return plugin._internal
        } catch {
          // try the next install location
        }
      }
      return null
    })()
  }
  return workbuddyHelpersPromise
}

async function readWorkBuddyExpiringSoon() {
  const got = await readProviderAuth("workbuddy", "workbuddy-ai")
  if (!got) return []
  const helpers = await loadWorkBuddyHelpers()
  const site = helpers?.SITES?.[got.provider]
  if (!helpers?.packagesOf || !helpers?.endOf || !site) return []
  const packs = await helpers.packagesOf(site, got.auth)
  const now = Date.now()
  const rows = []
  for (const p of packs) {
    if (String(p?.CapacityType) === "4") continue
    const remain = num(Number(p?.CycleCapacityRemainPrecise ?? p?.CycleCapacityRemain))
    const end = helpers.endOf(p)
    if (!(remain > 0) || !(end > now)) continue
    const attr = (key) => p?.AccountAttributes?.find((x) => x?.Key === key)?.Value
    const source = str(attr("grantReason")) || str(attr("grantSource")) || str(p?.PackageName) || str(p?.SubProductName) || "WorkBuddy credits"
    rows.push({
      name: source,
      at: new Date(end).toISOString(),
      amount: Math.round(remain * 100) / 100,
      unit: str(p?.CapacityUnit) || "credits",
    })
  }
  return rows.sort((a, b) => a.at.localeCompare(b.at))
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
    const icon = await dataUri(current.icon, fallback) || await dataUri(fallback?.icon, fallback)
    byId.set(id, { name: str(fallback?.name) || current.name, icon })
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
    expiringSoon: [],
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
  const accounts = list.map(slimQuota)
  if (accounts.some((a) => a.provider === "trae-cn")) {
    try {
      const expiringSoon = await readTraeExpiringSoon()
      for (const a of accounts) if (a.provider === "trae-cn") a.expiringSoon = expiringSoon
    } catch (e) {
      console.error("quota-expiry: reading Trae batches:", e)
    }
  }
  if (accounts.some((a) => a.provider === "workbuddy" || a.provider === "workbuddy-ai")) {
    try {
      const expiringSoon = await readWorkBuddyExpiringSoon()
      for (const a of accounts) if (a.provider === "workbuddy" || a.provider === "workbuddy-ai") a.expiringSoon = expiringSoon
    } catch (e) {
      console.error("quota-expiry: reading WorkBuddy packages:", e)
    }
  }
  return accounts
}

let lastAccounts = null
let snapshot = null
let snapshotAt = 0
let snapshotPromise = null

async function collectSnapshot() {
  if (snapshot && Date.now() - snapshotAt < REFRESH_MS) return snapshot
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

    const path = (req.url || "/").split("?")[0]
    if (path === "/api/data") {
      if (!sameToken(req.headers[TOKEN_HEADER], token)) {
        return send(res, 401, "application/json; charset=utf-8", JSON.stringify({ error: "unauthorized" }))
      }
      try {
        const data = await collectSnapshot()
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
