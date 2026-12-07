import { randomBytes, timingSafeEqual } from "node:crypto"
import { spawn } from "node:child_process"
import { dirname, relative, resolve, sep } from "node:path"

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.name = "HttpError"
    this.status = status
    Object.assign(this, extra)
  }
}

export function errText(e) {
  if (e instanceof Error) return e.message || String(e)
  return String(e ?? "unknown error")
}

export function nowIso() {
  return new Date().toISOString()
}

export function randomId(prefix = "id") {
  return `${prefix}_${randomBytes(9).toString("hex")}`
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

export function stripAnsi(s) {
  return String(s ?? "").replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r/g, "")
}

export function isPort(v) {
  const n = Number(v)
  return Number.isInteger(n) && n >= 1 && n <= 65535
}

export function parsePort(v) {
  if (!isPort(v)) throw new HttpError(400, `not a TCP port: ${v}`)
  return Number(v)
}

// "8088", "localhost:8088" and "http://127.0.0.1:8088" all mean the same local
// service. The other schemes cloudflared accepts are kept as they are.
const SERVICE_PREFIXES = ["http://", "https://", "tcp://", "ssh://", "rdp://", "unix:", "socks5://"]
const BUILTIN_SERVICES = ["hello_world", "http_status:404", "http_status:200", "http_status:403", "http_status:500"]

export function normalizeService(input) {
  let s = String(input ?? "").trim()
  if (!s) throw new HttpError(400, "the local service is empty")
  if (BUILTIN_SERVICES.includes(s)) return s
  if (/^\d+$/.test(s)) return `http://127.0.0.1:${parsePort(s)}`
  if (/^\[[0-9a-fA-F:]+\]:\d+$/.test(s)) s = `http://${s}`
  else if (/^[a-zA-Z0-9._-]+:\d+(\/.*)?$/.test(s)) s = `http://${s}`
  if (s.startsWith("unix:")) {
    const p = s.slice(5)
    if (!p || p.includes("\0")) throw new HttpError(400, "the unix socket path is empty")
    return `unix:${p}`
  }
  if (s.startsWith("socks5://")) {
    const u = new URL(s.replace("socks5://", "http://"))
    if (!u.port) throw new HttpError(400, "the socks5 service needs a port")
    return `socks5://${u.hostname}:${u.port}`
  }
  if (!SERVICE_PREFIXES.some((p) => s.startsWith(p))) {
    throw new HttpError(400, "the service must be a port, a URL, tcp://, ssh://, rdp://, unix:/…, hello_world or http_status:…")
  }
  if (s.startsWith("http://") || s.startsWith("https://")) {
    let u
    try {
      u = new URL(s)
    } catch {
      throw new HttpError(400, "the service URL is not valid")
    }
    if (!u.hostname) throw new HttpError(400, "the service URL has no host")
    if (!u.port && u.protocol === "http:") u.port = "80"
    if (!u.port && u.protocol === "https:") u.port = "443"
    return u.toString().replace(/\/$/, "")
  }
  return s
}

export function isHttpService(service) {
  return /^https?:\/\//.test(service || "")
}

export function servicePort(service) {
  try {
    if (/^https?:\/\//.test(service)) {
      const u = new URL(service)
      return Number(u.port || (u.protocol === "https:" ? 443 : 80))
    }
  } catch {}
  return 0
}

// A quick tunnel is a plain --url: cloudflared accepts only http/https there.
export function normalizeHttpTarget(input) {
  const s = normalizeService(input)
  if (!isHttpService(s)) throw new HttpError(400, "a random Cloudflare address can only serve an http:// or https:// target")
  return s
}

export function hostnameOK(name, { wildcard = true } = {}) {
  const s = String(name ?? "").trim().toLowerCase()
  if (!s || s.length > 253) return false
  if (/\s|[/:@]/.test(s)) return false
  if (s === "*") return wildcard
  const body = wildcard ? s.replace(/^\*\./, "") : s
  if (!body) return false
  if (s.includes("*") && !s.startsWith("*.")) return false
  const labels = body.split(".")
  if (labels.length < 2) return false
  return labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))
}

export function normalizeHostname(name, opts) {
  const s = String(name ?? "").trim().toLowerCase().replace(/\.$/, "")
  if (!hostnameOK(s, opts)) throw new HttpError(400, "the hostname is not a valid DNS name on Cloudflare")
  return s
}

// cloudflared reads the path as a Go regular expression. JavaScript and Go
// disagree on a few constructs, so the final word is `ingress validate`; here
// we only catch the obvious mistakes before running it.
export function pathOK(path) {
  const s = String(path ?? "")
  if (!s) return true
  if (s.length > 512) return false
  try {
    new RegExp(s)
  } catch {
    return false
  }
  return true
}

export function normalizePath(path) {
  const s = String(path ?? "").trim()
  if (!s) return ""
  if (!pathOK(s)) throw new HttpError(400, "the path is not a valid regular expression")
  return s
}

export function redact(value) {
  const s = String(value ?? "")
  if (s.length <= 8) return "••••"
  return `${s.slice(0, 4)}…${s.slice(-4)}`
}

export function tokenOK(got, want) {
  const a = Buffer.from(String(got ?? ""))
  const b = Buffer.from(String(want ?? ""))
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

export function insideDir(root, file) {
  const rel = relative(resolve(root), resolve(file))
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(`..${sep}`) && !/^[a-zA-Z]:/.test(rel) && !rel.startsWith(sep)
}

export function mimeOf(file) {
  const ext = String(file).slice(String(file).lastIndexOf(".")).toLowerCase()
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".mjs": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".ico": "image/x-icon",
      ".woff2": "font/woff2",
      ".map": "application/json; charset=utf-8"
    }[ext] || "application/octet-stream"
  )
}

export async function fetchJson(url, { method = "GET", headers = {}, body, timeout = 15000, signal } = {}) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  const onAbort = () => ctl.abort()
  if (signal) signal.addEventListener("abort", onAbort, { once: true })
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      signal: ctl.signal
    })
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    return { res, status: res.status, ok: res.ok, data, text }
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener("abort", onAbort)
  }
}

// Open a public URL in the user's own browser from the local service. The
// page frame is sandboxed, so window.open does not work there.
export function openExternal(url) {
  let u
  try {
    u = new URL(String(url))
  } catch {
    throw new HttpError(400, "not a URL")
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new HttpError(400, "only http(s) links can be opened")
  const platform = process.platform
  const args =
    platform === "darwin"
      ? ["open", [u.toString()]]
      : platform === "win32"
        ? ["cmd", ["/c", "start", "", u.toString()]]
        : ["xdg-open", [u.toString()]]
  const child = spawn(args[0], args[1], { detached: true, stdio: "ignore", windowsHide: true })
  child.on("error", () => {})
  child.unref()
}

export function dirnameOf(p) {
  return dirname(p)
}
