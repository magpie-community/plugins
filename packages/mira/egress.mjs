// Egress: the layer that decides what the relay actually sees on the wire.
//
// Two things are separable and both matter:
//
//   1. Which headers go out — that is the caller's business (provider.mjs
//      builds them from a whitelist profile).
//   2. How they get there — the TLS ClientHello, the HTTP/2 settings, and how
//      many connections are opened. That is what this file owns.
//
// Node's own TLS stack is OpenSSL, so its ClientHello is a fingerprint no
// Mira client ever produces. `tools/egress.py` is a sidecar that speaks the
// same request through curl_cffi with a Chrome impersonation profile, which
// is the closest thing to the Electron client this machine can produce. When
// the sidecar is unavailable the module falls back to Node's own stack with a
// single reused keep-alive connection per account, which at least removes the
// "new TLS handshake for every request" signal.

import https from "node:https"
import http from "node:http"
import tls from "node:tls"
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { homedir } from "node:os"

const HERE = dirname(fileURLToPath(import.meta.url))

export const CONFIG = process.env.MIRA_EGRESS_CONFIG || join(homedir(), ".mirasim", "mira-egress.json")

let RELAY = "https://relay.mirasim.ai"
let pythonBin = process.env.MIRA_PYTHON || "python"

export function configure({ relay } = {}) {
  if (relay) RELAY = relay
}

// Per-account egress settings: a sticky proxy and an impersonation profile.
// Keeping one account on one exit IP is the point — a single host that mixes
// several userIds over one address is the correlation the relay can act on.
//
//   { "usr_c317…": { "proxy": "http://user:pass@host:port", "impersonate": "chrome" } }
export function egressFor(accountId) {
  let cfg = {}
  try {
    cfg = JSON.parse(readFileSync(CONFIG, "utf8"))
  } catch {
    return {}
  }
  const entry = accountId ? cfg[accountId] : null
  const fallback = cfg.default
  return { ...(fallback || {}), ...(entry || {}) }
}

// ---- node backend ---------------------------------------------------------

const agents = new Map()

// One socket per account, kept alive: the relay then sees a single long-lived
// connection the way it does from the app, instead of a fresh handshake for
// every call.
function agentFor(accountId) {
  const key = accountId || "-"
  let agent = agents.get(key)
  if (!agent) {
    agent = new https.Agent({
      keepAlive: true,
      maxSockets: 1,
      maxFreeSockets: 1,
      keepAliveMsecs: 60_000,
      scheduling: "fifo",
    })
    agents.set(key, agent)
  }
  return agent
}

// connectVia opens a CONNECT tunnel through an HTTP proxy. Node's Agent has no
// proxy support of its own, and without this the fallback backend simply stops
// working wherever the relay is only reachable through one.
function connectVia(proxyUrl, host, port) {
  return new Promise((resolve, reject) => {
    const p = new URL(proxyUrl)
    const headers = { host: `${host}:${port}` }
    if (p.username) {
      const auth = Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString("base64")
      headers["proxy-authorization"] = `Basic ${auth}`
    }
    const req = http.request({
      host: p.hostname,
      port: Number(p.port) || 80,
      method: "CONNECT",
      path: `${host}:${port}`,
      headers,
      agent: false,
    })
    req.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`egress: proxy CONNECT answered ${res.statusCode}`))
        return
      }
      resolve(socket)
    })
    req.on("error", reject)
    req.end()
  })
}

function rawRequest(url, { method, headers, body, agent, proxy }) {
  const u = new URL(url)
  const h = { ...headers }
  // Without an explicit length Node falls back to chunked, and a hop that only
  // reads content-length then sees an empty body. The relay wants a length.
  if (body?.length && !Object.keys(h).some((k) => k.toLowerCase() === "content-length")) {
    h["content-length"] = String(body.length)
  }
  const usable = agent && agent.protocol === u.protocol ? agent : undefined

  const run = (extra = {}) =>
    new Promise((resolve, reject) => {
      const req = (u.protocol === "http:" ? http : https).request(
        u,
        { method, headers: h, agent: usable, ...extra },
        (res) => resolve({ status: res.statusCode || 0, headers: res.headers, body: res }),
      )
      req.on("error", reject)
      if (body?.length) req.write(body)
      req.end()
    })

  if (!proxy || u.protocol !== "https:") return run()
  return connectVia(proxy, u.hostname, Number(u.port) || 443).then((socket) =>
    run({
      agent: undefined,
      createConnection: () => tls.connect({ socket, servername: u.hostname }),
    }),
  )
}

// ---- sidecar backend ------------------------------------------------------

let sidecarPort = 0
let sidecarStarting = null
let sidecarChild = null

export const sidecar = () => sidecarPort

function spawnSidecar(impersonate) {
  return new Promise((resolve, reject) => {
    const script = join(HERE, "tools", "egress.py")
    const child = spawn(
      pythonBin,
      [script, "--upstream", RELAY, "--impersonate", impersonate || "chrome"],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    )
    let out = ""
    let err = ""
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      reject(new Error("egress sidecar did not report a port in 10s"))
    }, 10_000)
    child.stdout.on("data", (c) => {
      out += c.toString("utf8")
      const m = /"port"\s*:\s*(\d+)/.exec(out)
      if (m) {
        clearTimeout(timer)
        sidecarPort = Number(m[1])
        sidecarChild = child
        resolve(sidecarPort)
      }
    })
    child.stderr.on("data", (c) => {
      err += c.toString("utf8")
    })
    child.on("exit", (code) => {
      clearTimeout(timer)
      sidecarPort = 0
      sidecarChild = null
      reject(new Error(`egress sidecar exited (${code}): ${err.slice(0, 200)}`))
    })
  })
}

// ensureSidecar starts the impersonating sidecar once. It is best effort: a
// missing python or a failed import just leaves the node backend in place.
export function ensureSidecar(impersonate) {
  if (process.env.MIRA_EGRESS === "node") return Promise.resolve(0)
  if (sidecarPort) return Promise.resolve(sidecarPort)
  if (sidecarStarting) return sidecarStarting
  sidecarStarting = spawnSidecar(impersonate)
    .catch(() => 0)
    .finally(() => {
      sidecarStarting = null
    })
  return sidecarStarting
}

export function stopSidecar() {
  if (sidecarChild) {
    try {
      sidecarChild.kill()
    } catch {}
  }
  sidecarChild = null
  sidecarPort = 0
}

// ---- public --------------------------------------------------------------

// send performs one request and resolves with a live stream, so callers can
// pipe an SSE body straight through without buffering it.
export async function send(url, { method = "POST", headers = {}, body = null, accountId = "" } = {}) {
  const cfg = egressFor(accountId)
  const proxy =
    cfg.proxy ||
    process.env.MIRA_EGRESS_PROXY ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    ""
  const port = await ensureSidecar(cfg.impersonate)
  if (port) {
    const h = { ...headers, "x-egress-url": url }
    if (proxy) h["x-egress-proxy"] = proxy
    if (cfg.impersonate) h["x-egress-impersonate"] = cfg.impersonate
    // The sidecar is local: a short-lived socket is fine, and it keeps the
    // upstream connection (the one that carries the fingerprint) in one place.
    return rawRequest(`http://127.0.0.1:${port}/__fetch`, {
      method,
      headers: h,
      body,
      agent: undefined,
    })
  }
  return rawRequest(url, { method, headers, body, agent: agentFor(accountId), proxy })
}

export async function sendJson(url, opts = {}) {
  const res = await send(url, opts)
  const text = await readAll(res.body)
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { ...res, text, json }
}

export function readAll(stream) {
  return new Promise((resolve, reject) => {
    const chunks = []
    stream.on("data", (c) => chunks.push(Buffer.from(c)))
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    stream.on("error", reject)
  })
}
