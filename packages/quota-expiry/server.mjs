// 页面插件的宿主服务：从本机网关读取额度，只在 loopback 上提供页面和 JSON。
// 页面通过每次启动生成的 token 读取 api/data；服务端同时检查 Host 和 Origin。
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
const SERVICE_NAME = "magpie-quota-expiry"
const TOKEN_HEADER = "x-page-token"
const TOKEN_PLACEHOLDER = "__MAGPIE_QUOTA_EXPIRY_KEY__"
const THEME_PLACEHOLDER = "__MAGPIE_QUOTA_EXPIRY_THEME__"
const LANG_PLACEHOLDER = "__MAGPIE_QUOTA_EXPIRY_LANG__"

// 和 magpie quota 一样：一分钟内查过的读数由网关直接给出，不会重复打厂商。
// 页面上的「刷新」会带 refresh=1，跳过这层缓存。
const REFRESH_MS = 60_000
const REQUEST_TIMEOUT_MS = 15_000

// 名称和图标优先来自 plugin-providers.json；这里只给没有配置图标的供应商
// 一个名字，以及 Trae 的轻量 SVG（单色，页面按主题着色）。不再内置位图。
const FALLBACK_PROVIDERS = {
  "trae-cn": { name: "Trae CN", icon: "assets/trae.svg" },
  "trae-global": { name: "Trae Global", icon: "assets/trae.svg" },
  "workbuddy": { name: "WorkBuddy" },
  "workbuddy-ai": { name: "WorkBuddy AI" },
  "sensenova-token-plan": { name: "商汤日日新" },
  "agnes": { name: "Agnes" },
  "agnes-cn": { name: "Agnes 中国站" },
}

const str = (v) => (typeof v === "string" ? v : "")
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null)

function magpieConfigDirs(extra) {
  const dirs = []
  if (extra) dirs.push(extra)
  if (process.env.MAGPIE_CONFIG_HOME) dirs.push(process.env.MAGPIE_CONFIG_HOME)
  if (process.env.XDG_CONFIG_HOME) dirs.push(join(process.env.XDG_CONFIG_HOME, "magpie"))
  dirs.push(join(homedir(), ".config", "magpie"))
  if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, "magpie"))
  // 便携版把配置放在 magpie 的工作目录里
  dirs.push(process.cwd())
  return [...new Set(dirs.filter(Boolean))]
}

// 一个供应商没有图标时，用首字母的轻量 SVG，不携带任何二进制资源。
function letterIcon(name) {
  const ch = [...String(name || "?")][0].toUpperCase().replace(/[<>&"']/g, "")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#8a8f98"/><text x="12" y="17" text-anchor="middle" font-family="-apple-system,Segoe UI,sans-serif" font-size="13" font-weight="600" fill="#fff">${ch}</text></svg>`
  return "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64")
}

async function providerInfoMap(dirs) {
  const paths = dirs.map((dir) => join(dir, "plugin-providers.json"))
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
    const name = str(fallback?.name) || current.name
    const icon = (await dataUri(current.icon)) || (await dataUri(fallback?.icon)) || letterIcon(name)
    byId.set(id, { name, icon, mono: await isMono(icon) })
  }
  for (const [id, fallback] of Object.entries(FALLBACK_PROVIDERS)) {
    if (byId.has(id)) continue
    const icon = (await dataUri(fallback.icon)) || letterIcon(fallback.name)
    byId.set(id, { name: str(fallback.name), icon, mono: await isMono(icon) })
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

async function dataUri(value) {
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
    const base64 = bytes.toString("base64")
    return base64.length <= DATA_URI_LIMIT ? `data:${mime};base64,${base64}` : ""
  } catch {
    return ""
  }
}

// 单色 SVG（用 currentColor）在页面里按主题着色，不在服务端写死白色：
// 写死白色在浅色主题下看不见。
async function isMono(icon) {
  if (!icon.startsWith("data:image/svg+xml;base64,")) return false
  try {
    const svg = Buffer.from(icon.slice("data:image/svg+xml;base64,".length), "base64").toString("utf8")
    return /currentColor/i.test(svg)
  } catch {
    return false
  }
}

function iso(v) {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

// 网关地址：MAGPIE_ADDR 优先；没有时读网关自己写的 gateway.json（便携版与
// 改过端口的用户都在这里），再退回默认端口。[::] 和 0.0.0.0 都归一成
// 127.0.0.1。
function normalizeAddr(addr) {
  const raw = String(addr || "").trim()
  if (!raw) return ""
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw)
      const host = u.hostname.replace(/^\[|\]$/g, "")
      if (host === "::" || host === "0.0.0.0") u.hostname = "127.0.0.1"
      return u.origin
    } catch {
      return ""
    }
  }
  let hostPort = raw
    .replace(/^\[::\]/, "127.0.0.1")
    .replace(/^::/, "127.0.0.1")
    .replace(/^0\.0\.0\.0/, "127.0.0.1")
    .replace(/^\[::1\]/, "127.0.0.1")
  return "http://" + hostPort
}

async function gatewayBase(dirs) {
  const fromEnv = normalizeAddr(process.env.MAGPIE_ADDR)
  if (fromEnv) return fromEnv
  for (const dir of dirs) {
    try {
      const value = JSON.parse(await readFile(join(dir, "gateway.json"), "utf8"))
      const addr = normalizeAddr(value?.addr)
      if (addr) return addr
    } catch {
      // try the next location
    }
  }
  return "http://127.0.0.1:3425"
}

function slimWindow(w) {
  return {
    name: str(w?.name),
    used: num(w?.used),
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
    from: str(q?.from),
    until: iso(q?.until),
    renew: str(q?.renew),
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
    if (info.mono) account.providerIconMono = true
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

function createReader(dirs) {
  let lastAccounts = null
  let snapshot = null
  let snapshotAt = 0
  let snapshotPromise = null
  return async function collectSnapshot(force = false) {
    if (!force && snapshot && Date.now() - snapshotAt < REFRESH_MS) return snapshot
    if (snapshotPromise) return snapshotPromise
    snapshotPromise = (async () => {
      let error = null
      try {
        const [accounts, providers] = await Promise.all([readQuotas(await gatewayBase(dirs)), providerInfoMap(dirs)])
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
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
}

// 允许被谁嵌入：Magpie 的桌面窗口在 macOS/Linux 上是 wails://localhost，
// 在 Windows（WebView2）上是 http://wails.localhost；magpie web 是
// 127.0.0.1/localhost 上的 http(s) 地址。不再用宽泛的 *。页面里的 token
// 只交给这些宿主，HTML 本身不带 CORS 头。
function frameAncestors(extraOrigins) {
  const list = ["'self'", "wails:", "http://wails.localhost:*", "http://127.0.0.1:*", "http://localhost:*", "https://127.0.0.1:*", "https://localhost:*"]
  for (const o of extraOrigins) list.push(o)
  return [...new Set(list)].join(" ")
}

function pageCsp(port, extraOrigins) {
  // Magpie 把页面放进 sandbox="allow-scripts" 的 iframe，文档是不透明
  // 源（origin 为 null）：'self' 匹配不到服务地址，所以把本机地址显式
  // 写进每个取资源的指令（WebKit 下尤其如此）。
  const own = `http://127.0.0.1:${port} http://localhost:${port}`
  return [
    `default-src 'self' ${own}`,
    `script-src 'self' ${own}`,
    `style-src 'self' 'unsafe-inline' ${own}`,
    `img-src 'self' data: ${own}`,
    `connect-src 'self' ${own}`,
    "object-src 'none'",
    "base-uri 'none'",
    `frame-ancestors ${frameAncestors(extraOrigins)}`,
  ].join("; ")
}

function configuredHosts() {
  const hosts = new Set()
  const hostnames = new Set()
  const origins = []
  for (const value of [process.env.ALLOWED_HOSTS, process.env.MAGPIE_WEB_URL]) {
    for (const part of String(value || "").split(",")) {
      const raw = part.trim()
      if (!raw) continue
      try {
        const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`)
        const hostname = u.hostname.replace(/^\[|\]$/g, "").toLowerCase()
        if (u.port) hosts.add(`${hostname}:${u.port}`)
        else hostnames.add(hostname)
        if (/^https?:\/\//i.test(raw)) origins.push(u.origin)
      } catch {
        // Ignore malformed host configuration.
      }
    }
  }
  return { hosts, hostnames, origins }
}

function hostAllowed(value, port, configured) {
  const raw = String(value || "").trim().toLowerCase()
  if (!raw) return false
  const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
  if (port === 80) {
    allowed.add("127.0.0.1")
    allowed.add("localhost")
  }
  if (allowed.has(raw)) return true
  if (configured.hosts.has(raw)) return true
  // configured hostname without a port: only on the port we listen on
  const hostname = raw.replace(/:\d+$/, "")
  return configured.hostnames.has(hostname) && raw === `${hostname}:${port}`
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

function page(port, token, theme, lang) {
  return readFile(join(PAGE_DIR, "index.html")).then((bytes) =>
    Buffer.from(
      bytes
        .toString("utf8")
        .replaceAll(TOKEN_PLACEHOLDER, token)
        .replaceAll(THEME_PLACEHOLDER, theme)
        .replaceAll(LANG_PLACEHOLDER, lang),
    ),
  )
}

async function probe(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(800) })
    if (!res.ok) return null
    const body = await res.json()
    return body?.service === SERVICE_NAME ? body : null
  } catch {
    return null
  }
}

export async function startServer(options = {}) {
  const requested = Number(options.port)
  const port = Number.isInteger(requested) && requested >= 0 && requested <= 65535 ? requested : DEFAULT_PORT
  const dirs = magpieConfigDirs(options.configDir)
  const readSnapshot = createReader(dirs)
  const token = randomBytes(32).toString("hex")
  const configured = configuredHosts()
  let actualPort = 0

  const server = createServer(async (req, res) => {
    if (!hostAllowed(req.headers.host || "", actualPort, configured)) {
      return send(res, 403, "text/plain; charset=utf-8", "loopback hosts only")
    }
    const ownOrigins = new Set([`http://127.0.0.1:${actualPort}`, `http://localhost:${actualPort}`])
    const origin = req.headers.origin
    // 沙盒 frame 的 Origin 是字面量 "null"；自己的地址也行；没有 Origin 的
    // 本机请求（curl、测试）也行。其他来源一律拒绝。
    if (origin !== undefined && origin !== "null" && !ownOrigins.has(origin)) {
      return send(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: "cross-origin reads are not allowed" }))
    }
    const cors = origin === "null" || ownOrigins.has(origin)
      ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" }
      : { Vary: "Origin" }

    const url = new URL(req.url || "/", "http://127.0.0.1")
    const path = url.pathname

    if (req.method === "OPTIONS") {
      if (path !== "/api/data") return send(res, 404, "text/plain; charset=utf-8", "not found")
      res.writeHead(204, {
        ...cors,
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "x-page-token, content-type",
        "Access-Control-Max-Age": "600",
        "Cache-Control": "no-store",
      })
      return res.end()
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      return send(res, 405, "text/plain; charset=utf-8", "method not allowed")
    }

    if (path === "/api/ping") {
      return send(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, service: SERVICE_NAME }), cors)
    }

    if (path === "/api/data") {
      if (!sameToken(req.headers[TOKEN_HEADER], token)) {
        return send(res, 401, "application/json; charset=utf-8", JSON.stringify({ error: "unauthorized" }), cors)
      }
      try {
        const data = await readSnapshot(url.searchParams.get("refresh") === "1")
        return send(res, 200, "application/json; charset=utf-8", JSON.stringify(data), cors)
      } catch (e) {
        return send(res, 500, "application/json; charset=utf-8", JSON.stringify({ error: String(e?.message || e) }), cors)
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
      if (file === "index.html") {
        const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light"
        const rawLang = url.searchParams.get("lang") || "zh"
        const lang = /^[a-zA-Z]{2,3}(-[a-zA-Z]{2,4})?$/.test(rawLang) ? rawLang : "zh"
        const body = await page(actualPort, token, theme, lang)
        return send(res, 200, MIME[".html"], body, {
          "Content-Security-Policy": pageCsp(actualPort, configured.origins),
          "Referrer-Policy": "no-referrer",
        })
      }
      const body = await readFile(join(PAGE_DIR, file))
      return send(res, 200, MIME[file.slice(file.lastIndexOf("."))], body, {
        "Content-Security-Policy": pageCsp(actualPort, configured.origins),
        "Referrer-Policy": "no-referrer",
      })
    } catch {
      return send(res, 500, "text/plain; charset=utf-8", "page unavailable")
    }
  })

  const listen = (p) => new Promise((resolve, reject) => {
    const onError = (e) => { server.off("listening", onListening); reject(e) }
    const onListening = () => { server.off("error", onError); resolve() }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(p, "127.0.0.1")
  })

  try {
    await listen(port)
  } catch (e) {
    if (e?.code !== "EADDRINUSE" || !(await probe(port))) throw e
    // 旧实例还占着端口：先复用它，让 Magpie 在加载窗口内成功；后台等它退出
    // 后由本实例接管同一个端口。
    actualPort = port
    let stopped = false
    let timer = null
    let wake = null
    const pause = (ms) => new Promise((resolve) => {
      wake = resolve
      timer = setTimeout(() => { timer = null; wake = null; resolve() }, ms)
      timer.unref?.()
    })
    const stop = () => {
      stopped = true
      if (timer) { clearTimeout(timer); timer = null }
      if (wake) { wake(); wake = null }
    }
    const takeover = (async () => {
      while (!stopped) {
        await pause(1000)
        if (stopped) return
        try {
          await listen(port)
          actualPort = port
          return
        } catch (err) {
          if (err?.code !== "EADDRINUSE") return
        }
      }
    })().catch(() => {})
    return {
      port,
      reused: true,
      close: async () => {
        stop()
        await takeover
        if (server.listening) await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
      },
    }
  }
  actualPort = server.address().port
  return {
    port: actualPort,
    reused: false,
    close: () => new Promise((resolve, reject) => server.close((e) => e ? reject(e) : resolve())),
  }
}
