// Everything the plugin does to Cloudflare goes through the `cloudflared`
// binary. One place finds it, runs it without a shell, and reads its output.
import { spawn } from "node:child_process"
import { access, chmod, constants, readdir } from "node:fs/promises"
import { join, delimiter } from "node:path"
import { fileExists, resolveOriginCert } from "./paths.mjs"
import { HttpError, errText, stripAnsi } from "./util.mjs"

const KNOWN_PATHS = [
  "/opt/homebrew/bin/cloudflared",
  "/usr/local/bin/cloudflared",
  "/usr/bin/cloudflared",
  "/snap/bin/cloudflared",
  "C:\\Program Files\\cloudflared\\cloudflared.exe"
]

async function executable(p) {
  if (!p) return false
  try {
    await access(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function detectBinary(preferred) {
  const tried = []
  const push = (p) => {
    if (p && !tried.includes(p)) tried.push(p)
  }
  push(preferred)
  push(process.env.CLOUDFLARED_BIN)
  for (const d of String(process.env.PATH || "").split(delimiter)) {
    if (!d) continue
    push(join(d, process.platform === "win32" ? "cloudflared.exe" : "cloudflared"))
  }
  for (const p of KNOWN_PATHS) push(p)
  for (const p of tried) if (await executable(p)) return p
  return ""
}

// cloudflared prints a JSON log line before some --output json payloads, so a
// plain JSON.parse of stdout fails. Find the first complete array or object.
export function extractJson(text) {
  const s = stripAnsi(String(text || ""))
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c !== "[" && c !== "{") continue
    let depth = 0
    let inStr = false
    let esc = false
    for (let j = i; j < s.length; j++) {
      const ch = s[j]
      if (inStr) {
        if (esc) esc = false
        else if (ch === "\\") esc = true
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') inStr = true
      else if (ch === "[" || ch === "{") depth++
      else if (ch === "]" || ch === "}") {
        depth--
        if (depth === 0) {
          try {
            return JSON.parse(s.slice(i, j + 1))
          } catch {
            break
          }
        }
      }
    }
  }
  return null
}

export function createCloudflared({ store, dataDir }) {
  let cachedBinary = ""
  let cachedVersion = ""
  let loginChild = null
  let loginUrl = ""
  let loginStartedAt = 0
  let loginError = ""

  async function binary() {
    if (cachedBinary) return cachedBinary
    const preferred = store ? store.get().settings.cloudflaredPath : ""
    cachedBinary = await detectBinary(preferred)
    return cachedBinary
  }

  function resetCache() {
    cachedBinary = ""
    cachedVersion = ""
  }

  async function run(args, { timeout = 60000, env = {}, input = null } = {}) {
    const bin = await binary()
    if (!bin) throw new HttpError(500, "cloudflared was not found on this machine. Install it, or set its path in Settings.")
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...env },
        windowsHide: true
      })
      const out = []
      const err = []
      let size = 0
      const cap = 4 * 1024 * 1024
      const take = (buf, arr) => {
        if (size > cap) return
        size += buf.length
        arr.push(buf)
      }
      child.stdout.on("data", (b) => take(b, out))
      child.stderr.on("data", (b) => take(b, err))
      let timer = null
      let timedOut = false
      if (timeout > 0) {
        timer = setTimeout(() => {
          timedOut = true
          try {
            child.kill("SIGTERM")
          } catch {}
          setTimeout(() => {
            try {
              child.kill("SIGKILL")
            } catch {}
          }, 3000)
        }, timeout)
      }
      child.on("error", (e) => {
        if (timer) clearTimeout(timer)
        reject(new HttpError(500, `could not run cloudflared: ${errText(e)}`))
      })
      child.on("close", (code, signal) => {
        if (timer) clearTimeout(timer)
        const stdout = Buffer.concat(out).toString("utf8")
        const stderr = Buffer.concat(err).toString("utf8")
        if (timedOut) return reject(new HttpError(504, `cloudflared ${args[0]} timed out after ${Math.round(timeout / 1000)}s`))
        resolve({ code: code ?? -1, signal, stdout, stderr, text: stripAnsi(stdout + "\n" + stderr) })
      })
      if (input != null) {
        child.stdin.end(input)
      } else {
        child.stdin.end()
      }
    })
  }

  async function version(force = false) {
    const bin = await binary()
    if (!bin) return { ok: false, path: "", version: "", error: "cloudflared not found" }
    if (cachedVersion && !force) return { ok: true, path: bin, version: cachedVersion }
    try {
      const r = await run(["--version"], { timeout: 15000 })
      const m = /cloudflared version (\S+)/.exec(r.text)
      cachedVersion = m ? m[1] : r.text.trim()
      return { ok: true, path: bin, version: cachedVersion }
    } catch (e) {
      return { ok: false, path: bin, version: "", error: errText(e) }
    }
  }

  function certPath() {
    return resolveOriginCert(process.env)
  }

  async function loggedIn() {
    return fileExists(certPath())
  }

  async function listTunnels() {
    const r = await run(["tunnel", "list", "--output", "json"], { timeout: 45000 })
    const data = extractJson(r.stdout)
    if (!Array.isArray(data)) throw new HttpError(502, friendly(r.text) || "cloudflared returned no tunnel list")
    // The zero time (0001-01-01) is "not deleted"; anything later is gone.
    return data
      .filter((t) => t && (!t.deleted_at || /^0001-01-01/.test(String(t.deleted_at))))
      .map((t) => ({
        id: String(t.id || ""),
        name: String(t.name || ""),
        createdAt: String(t.created_at || ""),
        connections: Array.isArray(t.connections) ? t.connections.length : 0,
        connectors: Array.isArray(t.connections)
          ? t.connections.map((c) => ({
              id: String(c.id || ""),
              colo: String(c.colo_name || ""),
              originIp: String(c.origin_ip || ""),
              openedAt: String(c.opened_at || ""),
              pending: c.is_pending_reconnect === true
            }))
          : []
      }))
  }

  async function createTunnel(name) {
    const r = await run(["tunnel", "create", name], { timeout: 90000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || `could not create tunnel ${name}`)
    const id =
      /with id ([0-9a-fA-F-]{16,})/.exec(r.text)?.[1] ||
      /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json/.exec(r.text)?.[1] ||
      ""
    const cred = /credentials written to (.+?)\.?\s*$/im.exec(r.text)?.[1]?.trim() || ""
    return { id, name, credentialsFile: cred, output: r.text }
  }

  async function deleteTunnel(idOrName, { force = false } = {}) {
    const args = ["tunnel", "delete", idOrName]
    if (force) args.push("--force")
    const r = await run(args, { timeout: 60000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not delete the tunnel")
    return r.text
  }

  async function cleanupTunnel(idOrName, connectorId = "") {
    const args = ["tunnel", "cleanup", idOrName]
    if (connectorId) args.push("--connector-id", connectorId)
    const r = await run(args, { timeout: 45000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not clean up the tunnel")
    return r.text
  }

  // `tunnel info` has no JSON output; its table is read line by line.
  async function tunnelInfo(idOrName) {
    const r = await run(["tunnel", "info", idOrName], { timeout: 45000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not read the tunnel's connectors")
    const lines = r.text.split("\n")
    const connectors = []
    let header = -1
    for (let i = 0; i < lines.length; i++) {
      if (/CONNECTOR ID/.test(lines[i])) {
        header = i
        break
      }
    }
    if (header >= 0) {
      for (let i = header + 1; i < lines.length; i++) {
        const line = lines[i].trim()
        if (!line) continue
        const cols = line.split(/\s+/)
        if (cols.length < 3) continue
        connectors.push({
          id: cols[0],
          createdAt: cols[1],
          architecture: cols[2],
          version: cols[3] || "",
          originIp: cols[4] || "",
          edge: cols.slice(5).join(" ")
        })
      }
    }
    return { connectors, text: r.text }
  }

  async function tunnelToken(idOrName) {
    const r = await run(["tunnel", "token", idOrName], { timeout: 45000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not read the tunnel token")
    return r.stdout.trim()
  }

  // Cloudflare's CLI prints progress to stderr, but the CNAME is created all
  // the same; the exit code is the answer.
  async function routeDns(idOrName, hostname, { overwrite = false } = {}) {
    const args = ["tunnel", "route", "dns", idOrName, hostname]
    if (overwrite) args.push("--overwrite-dns")
    const r = await run(args, { timeout: 60000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || `could not point ${hostname} at the tunnel`)
    return r.text
  }

  async function routeLb(idOrName, hostname, pool) {
    const r = await run(["tunnel", "route", "lb", idOrName, hostname, pool], { timeout: 60000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not create the load balancer route")
    return r.text
  }

  async function validateIngress(configFile) {
    const r = await run(["tunnel", "--config", configFile, "ingress", "validate"], { timeout: 30000 })
    return { ok: r.code === 0, text: r.text.trim() || (r.code === 0 ? "valid" : "invalid") }
  }

  async function ingressRule(configFile, url) {
    const r = await run(["tunnel", "--config", configFile, "ingress", "rule", url], { timeout: 30000 })
    return { ok: r.code === 0, text: r.text.trim() }
  }

  async function ipRoutes() {
    const r = await run(["tunnel", "route", "ip", "list", "--output", "json"], { timeout: 45000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not list private routes")
    const data = extractJson(r.stdout)
    const rows = Array.isArray(data) ? data : []
    return rows.map((x) => ({
      id: String(x.id || ""),
      cidr: String(x.network || x.cidr || ""),
      tunnelId: String(x.tunnel_id || x.tunnelId || ""),
      tunnelName: String(x.tunnel_name || ""),
      vnetId: String(x.virtual_network_id || ""),
      comment: String(x.comment || ""),
      createdAt: String(x.created_at || "")
    }))
  }

  async function ipRouteAdd(cidr, tunnelId, { vnet = "", comment = "" } = {}) {
    const args = ["tunnel", "route", "ip", "add"]
    if (vnet) args.push("--vnet", vnet)
    // COMMENT is a third positional argument, not a flag.
    args.push(cidr, tunnelId)
    if (comment) args.push(comment)
    const r = await run(args, { timeout: 60000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not add the private route")
    return r.text
  }

  async function ipRouteDelete(idOrCidr, { vnet = "" } = {}) {
    const args = ["tunnel", "route", "ip", "delete"]
    if (vnet) args.push("--vnet", vnet)
    args.push(idOrCidr)
    const r = await run(args, { timeout: 60000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not delete the private route")
    return r.text
  }

  async function vnets() {
    const r = await run(["tunnel", "vnet", "list", "--output", "json"], { timeout: 45000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not list virtual networks")
    const data = extractJson(r.stdout)
    const rows = Array.isArray(data) ? data : []
    return rows.map((v) => ({
      id: String(v.id || ""),
      name: String(v.name || ""),
      comment: String(v.comment || ""),
      isDefault: v.is_default_network === true,
      createdAt: String(v.created_at || "")
    }))
  }

  async function vnetAdd(name, { comment = "", makeDefault = false } = {}) {
    const args = ["tunnel", "vnet", "add"]
    if (makeDefault) args.push("--default")
    args.push(name)
    if (comment) args.push(comment)
    const r = await run(args, { timeout: 60000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not add the virtual network")
    return extractJson(r.stdout) || { output: r.text }
  }

  async function vnetUpdate(id, { name = "", comment = "", makeDefault = false } = {}) {
    const args = ["tunnel", "vnet", "update"]
    if (name) args.push("--name", name)
    if (comment) args.push("--comment", comment)
    if (makeDefault) args.push("--default")
    args.push(id)
    const r = await run(args, { timeout: 60000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not update the virtual network")
    return r.text
  }

  async function vnetDelete(idOrName) {
    const r = await run(["tunnel", "vnet", "delete", idOrName], { timeout: 60000 })
    if (r.code !== 0) throw new HttpError(502, friendly(r.text) || "could not delete the virtual network")
    return r.text
  }

  async function diag() {
    const r = await run(["tunnel", "diag"], { timeout: 30000 })
    // The command collects the report and prints where it put it.
    return { ok: r.code === 0, text: r.text.trim() }
  }

  // `tunnel login` opens a browser and waits. It is the user's own click, so
  // it keeps running until cert.pem appears (or they cancel).
  function loginState() {
    return {
      running: Boolean(loginChild),
      url: loginUrl,
      startedAt: loginStartedAt,
      error: loginError
    }
  }

  async function startLogin() {
    if (loginChild) return loginState()
    if (await loggedIn()) return { ...loginState(), already: true }
    const bin = await binary()
    if (!bin) throw new HttpError(500, "cloudflared was not found on this machine.")
    loginUrl = ""
    loginError = ""
    loginStartedAt = Date.now()
    const child = spawn(bin, ["tunnel", "login"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    loginChild = child
    const read = (buf) => {
      const text = stripAnsi(buf.toString("utf8"))
      const m = /(https?:\/\/\S+)/.exec(text)
      if (m && !loginUrl) loginUrl = m[1].replace(/[)\].,]+$/, "")
    }
    child.stdout.on("data", read)
    child.stderr.on("data", read)
    const done = () => {
      loginChild = null
    }
    child.on("error", (e) => {
      loginError = errText(e)
      done()
    })
    child.on("close", () => done())
    return loginState()
  }

  async function cancelLogin() {
    if (!loginChild) return
    try {
      loginChild.kill("SIGTERM")
    } catch {}
    loginChild = null
  }

  // Credentials that came from `tunnel create` live next to cert.pem. When the
  // CLI did not print the path, look for <id>.json there.
  async function findCredentials(id) {
    if (!id) return ""
    const dir = resolveOriginCert(process.env).replace(/[\\/][^\\/]+$/, "")
    const file = join(dir, `${id}.json`)
    if (await fileExists(file)) return file
    try {
      const names = await readdir(dir)
      const hit = names.find((n) => n.startsWith(id) && n.endsWith(".json"))
      if (hit) return join(dir, hit)
    } catch {}
    return ""
  }

  return {
    binary,
    resetCache,
    run,
    version,
    certPath,
    loggedIn,
    listTunnels,
    createTunnel,
    deleteTunnel,
    cleanupTunnel,
    tunnelInfo,
    tunnelToken,
    routeDns,
    routeLb,
    validateIngress,
    ingressRule,
    ipRoutes,
    ipRouteAdd,
    ipRouteDelete,
    vnets,
    vnetAdd,
    vnetUpdate,
    vnetDelete,
    diag,
    loginState,
    startLogin,
    cancelLogin,
    findCredentials
  }
}

// cloudflared's errors are often a wall of log lines. The client cares about
// the sentence at the end.
export function friendly(text) {
  const lines = stripAnsi(String(text || ""))
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
  const useful = lines.filter((l) => !/^\{?"level":/.test(l) && !/^time=/.test(l))
  const last = useful.filter((l) => /error|failed|not found|denied|invalid|refus/i.test(l))
  return (last.at(-1) || useful.at(-1) || "").slice(0, 600)
}
