// Runs cloudflared on the user's behalf and is honest about what it started.
// Only processes this plugin launched are ever stopped; a tunnel someone else
// runs is merely reported.
import { spawn } from "node:child_process"
import { appendFile, mkdir, open, readdir, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { buildIngress, buildTunnelConfig } from "./config.mjs"
import { originToConfig } from "./schema.mjs"
import { fileExists, isPidAlive, readJson, writeJsonAtomic } from "./paths.mjs"
import { HttpError, errText, sleep } from "./util.mjs"

const QUICK_URL = /https:\/\/[a-z0-9][a-z0-9-]*\.trycloudflare\.com/i
const MAX_RESTARTS = 3

function keyOfShare(id) {
  return `share:${id}`
}
function keyOfTunnel(id) {
  return `tunnel:${id}`
}
function splitKey(key) {
  const [kind, id] = String(key).split(":")
  return { kind, id }
}

export function createSupervisor({ store, cloudflared, dataDir, log = () => {} }) {
  const runDir = join(dataDir, "run")
  const configDir = join(dataDir, "tunnels")
  const logDir = join(dataDir, "logs")
  const runs = new Map()
  let shuttingDown = false
  let pending = [] // autostart entries waiting for the page's decision

  function retention() {
    return store.get().settings.logRetention || 2000
  }

  async function init() {
    await mkdir(runDir, { recursive: true, mode: 0o700 })
    await mkdir(configDir, { recursive: true, mode: 0o700 })
    await mkdir(logDir, { recursive: true, mode: 0o700 })
    await reconcile()
  }

  // A previous host may have left cloudflared running with a pipe we can no
  // longer read. Stop only those we recorded, and only if the pid is still a
  // cloudflared whose command line names our file.
  async function reconcile() {
    let names = []
    try {
      names = await readdir(runDir)
    } catch {
      return
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue
      const file = join(runDir, name)
      const rec = await readJson(file, null)
      if (rec && rec.pid && isPidAlive(rec.pid)) {
        const cmd = await processCommand(rec.pid)
        if (/cloudflared/.test(cmd) && (rec.marker ? cmd.includes(rec.marker) : true)) {
          await killPid(rec.pid)
        }
      }
      await unlink(file).catch(() => {})
      await unlink(file.replace(/\.json$/, ".pid")).catch(() => {})
    }
  }

  async function processCommand(pid) {
    if (process.platform === "win32") return ""
    return new Promise((resolve) => {
      const child = spawn("ps", ["-p", String(pid), "-o", "command="], { stdio: ["ignore", "pipe", "ignore"] })
      const out = []
      child.stdout.on("data", (b) => out.push(b))
      child.on("error", () => resolve(""))
      child.on("close", () => resolve(Buffer.concat(out).toString("utf8").trim()))
    })
  }

  async function killPid(pid) {
    try {
      process.kill(pid, "SIGTERM")
    } catch {
      return
    }
    for (let i = 0; i < 25; i++) {
      if (!isPidAlive(pid)) return
      await sleep(200)
    }
    try {
      process.kill(pid, "SIGKILL")
    } catch {}
  }

  function runRecord(key) {
    return runs.get(key) || null
  }

  function publicRun(key) {
    const r = runRecord(key)
    if (!r) return { status: "stopped", pid: 0, url: "", error: "", startedAt: 0, restarts: 0, exitCode: null }
    return {
      status: r.status,
      pid: r.pid || 0,
      url: r.url || "",
      error: r.error || "",
      startedAt: r.startedAt || 0,
      restarts: r.restarts || 0,
      exitCode: r.exitCode ?? null
    }
  }

  function pushLog(key, chunk) {
    const r = runRecord(key)
    if (!r) return
    const text = String(chunk)
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trimEnd()
      if (!line) continue
      r.logs.push(line)
    }
    const cap = retention()
    if (r.logs.length > cap) r.logs.splice(0, r.logs.length - cap)
    appendFile(join(logDir, `${key.replace(":", "-")}.log`), text).catch(() => {})
  }

  async function logs(key, tail = 400) {
    const r = runRecord(key)
    if (!r) return []
    return r.logs.slice(-Math.max(1, Math.min(tail, 5000)))
  }

  // --- quick shares ------------------------------------------------------

  function quickArgs(share) {
    const args = ["tunnel", "--url", share.target.url]
    if (share.run.noAutoupdate !== false) args.push("--no-autoupdate")
    else if (share.run.autoupdateFreq) args.push("--autoupdate-freq", share.run.autoupdateFreq)
    if (share.run.protocol && share.run.protocol !== "auto") args.push("--protocol", share.run.protocol)
    if (share.run.region) args.push("--region", share.run.region)
    if (share.run.edgeIpVersion && share.run.edgeIpVersion !== "4") args.push("--edge-ip-version", share.run.edgeIpVersion)
    if (share.run.edgeBindAddress) args.push("--edge-bind-address", share.run.edgeBindAddress)
    if (share.run.loglevel && share.run.loglevel !== "info") args.push("--loglevel", share.run.loglevel)
    if (share.run.metrics) args.push("--metrics", share.run.metrics)
    if (share.run.postQuantum) args.push("--post-quantum")
    if (share.run.disablePathNormalization === false) args.push("--disable-path-normalization=false")
    if (share.run.output === "json") args.push("--output", "json")
    const origin = originToConfig(share.originRequest)
    if (origin.httpHostHeader) args.push("--http-host-header", origin.httpHostHeader)
    if (origin.originServerName) args.push("--origin-server-name", origin.originServerName)
    if (origin.caPool) args.push("--origin-ca-pool", origin.caPool)
    if (origin.noTLSVerify) args.push("--no-tls-verify")
    if (origin.disableChunkedEncoding) args.push("--no-chunked-encoding")
    if (origin.http2Origin) args.push("--http2-origin", "true")
    if (origin.proxyAddress) args.push("--proxy-address", origin.proxyAddress)
    if (origin.proxyPort) args.push("--proxy-port", String(origin.proxyPort))
    return args
  }

  async function startQuick(share) {
    const key = keyOfShare(share.id)
    const existing = runRecord(key)
    if (existing?.child) return publicRun(key)
    const bin = await cloudflared.binary()
    if (!bin) throw new HttpError(500, "cloudflared was not found on this machine. Install it, or set its path in Settings.")

    const pidFile = join(runDir, `${key.replace(":", "-")}.pid`)
    const recordFile = join(runDir, `${key.replace(":", "-")}.json`)
    await unlink(pidFile).catch(() => {})
    await writeFile(join(logDir, `${key.replace(":", "-")}.log`), "").catch(() => {})

    const args = [...quickArgs(share), "--pidfile", pidFile]
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    const entry = {
      key,
      kind: "quick",
      id: share.id,
      child,
      pid: child.pid,
      startedAt: Date.now(),
      status: "starting",
      url: "",
      error: "",
      logs: [],
      restarts: 0,
      intentionalStop: false,
      restartTimer: null,
      urlTimer: null,
      marker: share.target.url
    }
    runs.set(key, entry)
    await writeJsonAtomic(recordFile, { pid: child.pid, startedAt: entry.startedAt, marker: share.target.url, key })
    pushLog(key, `$ cloudflared ${args.join(" ")}`)

    const scan = (buf) => {
      const text = buf.toString("utf8")
      pushLog(key, text)
      const m = QUICK_URL.exec(text)
      if (m && !entry.url) {
        entry.url = m[0]
        entry.status = "running"
        store.update((s) => {
          const sh = s.shares.find((x) => x.id === share.id)
          if (sh) {
            sh.quick.lastUrl = m[0]
            sh.quick.lastUrlAt = Date.now()
            sh.desired = "running"
            sh.updatedAt = new Date().toISOString()
          }
        })
      }
      if (/429/.test(text)) {
        entry.error = "Cloudflare is rate-limiting quick tunnels right now (HTTP 429). Try again later, or use a custom hostname."
      } else if (/failed to request quick Tunnel|quick tunnel provisioning failed/i.test(text) && !entry.error) {
        entry.error = "Cloudflare refused to create the quick tunnel. A custom hostname is the reliable option."
      }
    }
    child.stdout.on("data", scan)
    child.stderr.on("data", scan)
    child.on("error", (e) => {
      entry.status = "error"
      entry.error = errText(e)
      pushLog(key, `! ${entry.error}`)
    })
    child.on("close", (code, signal) => {
      entry.exitCode = code
      entry.child = null
      if (entry.urlTimer) clearTimeout(entry.urlTimer)
      if (entry.intentionalStop || shuttingDown) {
        entry.status = "stopped"
        return
      }
      entry.status = "error"
      if (!entry.error) entry.error = code === 0 ? "the tunnel stopped" : `cloudflared exited with code ${code ?? signal}`
      pushLog(key, `! ${entry.error}`)
      scheduleRestart(key)
    })
    // A quick tunnel that never gets a URL is failing; say so instead of
    // leaving the card spinning forever.
    entry.urlTimer = setTimeout(() => {
      if (!entry.url && entry.child && entry.status === "starting") {
        entry.error = "No address after 30 seconds. Cloudflare may be refusing quick tunnels on this network; a custom hostname is the alternative."
        entry.status = "error"
      }
    }, 30000)
    return publicRun(key)
  }

  // --- named tunnels -----------------------------------------------------

  async function tunnelRules(tunnelId) {
    const tunnel = store.findTunnel(tunnelId)
    if (!tunnel) throw new HttpError(404, "the tunnel is gone")
    const shares = store
      .get()
      .shares.filter((s) => s.mode === "custom" && s.custom.tunnelId === tunnel.id && s.desired === "running" && s.custom.hostname)
    const extras = shares.map((s) => {
      const rule = { hostname: s.custom.hostname, service: s.target.url }
      if (s.custom.path) rule.path = s.custom.path
      const origin = originToConfig(s.originRequest)
      if (Object.keys(origin).length) rule.originRequest = origin
      return rule
    })
    return buildIngress(tunnel, extras)
  }

  async function ensureConfig(tunnel) {
    if (tunnel.management === "remote") return ""
    const cred = tunnel.credentialsFile || (await cloudflared.findCredentials(tunnel.id))
    if (!cred || !(await fileExists(cred))) {
      throw new HttpError(400, "this tunnel's credentials file is missing. Create the tunnel again, or point the plugin at the credentials JSON.")
    }
    const ingress = await tunnelRules(tunnel.id)
    if (!ingress.length) throw new HttpError(400, "this tunnel has no ingress rules yet")
    const yaml = buildTunnelConfig({ tunnel, credentialsFile: cred, ingress, originRequest: tunnel.originRequest })
    const file = join(configDir, `${tunnel.id || tunnel.name}.yml`)
    await writeFile(file, yaml, { mode: 0o600 })
    const check = await cloudflared.validateIngress(file)
    if (!check.ok) throw new HttpError(400, `the generated configuration did not validate: ${check.text.slice(0, 400)}`)
    store.update((s) => {
      const t = s.tunnels.find((x) => x.id === tunnel.id)
      if (t) {
        t.configFile = file
        t.credentialsFile = cred
      }
    })
    return file
  }

  async function startTunnel(tunnelId) {
    const tunnel = store.findTunnel(tunnelId)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    const key = keyOfTunnel(tunnel.id)
    const existing = runRecord(key)
    if (existing?.child) return publicRun(key)
    const bin = await cloudflared.binary()
    if (!bin) throw new HttpError(500, "cloudflared was not found on this machine.")

    const args = []
    let env = {}
    let target = ""
    if (tunnel.management === "remote") {
      const token = store.tunnelToken(tunnel.id)
      if (!token) throw new HttpError(400, "this remote tunnel has no token saved; add it under the tunnel's settings")
      env = { TUNNEL_TOKEN: token }
      args.push("tunnel", "run", "--token", token)
    } else {
      const configFile = await ensureConfig(tunnel)
      target = tunnel.id || tunnel.name
      args.push("tunnel", "--config", configFile)
    }
    // cloudflared's CLI takes run flags before the subcommand; anything after
    // the tunnel id is read as another positional argument.
    const run = tunnel.run
    if (tunnel.management !== "remote") {
      if (run.noAutoupdate !== false) args.push("--no-autoupdate")
      else if (run.autoupdateFreq) args.push("--autoupdate-freq", run.autoupdateFreq)
      if (run.protocol && run.protocol !== "auto") args.push("--protocol", run.protocol)
      if (run.region) args.push("--region", run.region)
      if (run.edgeIpVersion && run.edgeIpVersion !== "4") args.push("--edge-ip-version", run.edgeIpVersion)
      if (run.edgeBindAddress) args.push("--edge-bind-address", run.edgeBindAddress)
      if (run.retries !== 5) args.push("--retries", String(run.retries))
      if (run.gracePeriod && run.gracePeriod !== "30s") args.push("--grace-period", run.gracePeriod)
      if (run.loglevel && run.loglevel !== "info") args.push("--loglevel", run.loglevel)
      if (run.metrics) args.push("--metrics", run.metrics)
      if (run.postQuantum) args.push("--post-quantum")
      if (run.disablePathNormalization === false) args.push("--disable-path-normalization=false")
      for (const a of run.dnsResolverAddrs || []) args.push("--dns-resolver-addrs", a)
      for (const [k, v] of Object.entries(run.tags || {})) args.push("--tag", `${k}=${v}`)
      if (run.output && run.output !== "default") args.push("--output", run.output)
      if (run.logfile) args.push("--logfile", run.logfile)
      if (run.logDirectory) args.push("--log-directory", run.logDirectory)
      if (run.origincert) args.push("--origincert", run.origincert)
    }
    const pidFile = join(runDir, `${key.replace(":", "-")}.pid`)
    const recordFile = join(runDir, `${key.replace(":", "-")}.json`)
    await unlink(pidFile).catch(() => {})
    await writeFile(join(logDir, `${key.replace(":", "-")}.log`), "").catch(() => {})
    args.push("--pidfile", pidFile)
    args.push("run")
    if (target) args.push(target)

    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env }, windowsHide: true })
    const entry = {
      key,
      kind: "tunnel",
      id: tunnel.id,
      child,
      pid: child.pid,
      startedAt: Date.now(),
      status: "starting",
      url: "",
      error: "",
      logs: [],
      restarts: 0,
      intentionalStop: false,
      restartTimer: null,
      marker: store.get().shares.find((s) => s.mode === "custom" && s.custom.tunnelId === tunnel.id)?.custom.hostname || tunnel.id
    }
    runs.set(key, entry)
    await writeJsonAtomic(recordFile, { pid: child.pid, startedAt: entry.startedAt, marker: entry.marker, key })
    // never log a token
    pushLog(key, `$ cloudflared ${args.map((a) => (a.startsWith("ey") && a.length > 60 ? "…" : a)).join(" ")}`)

    const scan = (buf) => {
      const text = buf.toString("utf8")
      pushLog(key, text)
      if (/Registered tunnel connection/i.test(text)) {
        entry.status = "running"
        entry.error = ""
      }
      if (/failed to|error|unable to/i.test(text) && /credentials|cert\.pem|origin cert|not found/i.test(text) && !entry.error) {
        entry.error = "cloudflared could not read this tunnel's credentials. Check that the origin certificate and credentials file still exist."
      }
      if (entry.status === "starting" && /Serve tunnel connection|Starting metrics/i.test(text)) entry.status = "running"
    }
    child.stdout.on("data", scan)
    child.stderr.on("data", scan)
    child.on("error", (e) => {
      entry.status = "error"
      entry.error = errText(e)
    })
    child.on("close", (code, signal) => {
      entry.exitCode = code
      entry.child = null
      if (entry.intentionalStop || shuttingDown) {
        entry.status = "stopped"
        return
      }
      entry.status = "error"
      if (!entry.error) entry.error = code === 0 ? "the tunnel stopped" : `cloudflared exited with code ${code ?? signal}`
      pushLog(key, `! ${entry.error}`)
      scheduleRestart(key)
    })
    setTimeout(() => {
      if (entry.status === "starting" && entry.child) entry.status = "running"
    }, 5000)
    return publicRun(key)
  }

  // --- stopping ----------------------------------------------------------

  async function stopKey(key, { markStopped = true } = {}) {
    const entry = runRecord(key)
    const { kind, id } = splitKey(key)
    if (markStopped) {
      store.update((s) => {
        if (kind === "share") {
          const sh = s.shares.find((x) => x.id === id)
          if (sh) sh.desired = "stopped"
        } else {
          const t = s.tunnels.find((x) => x.id === id)
          if (t) t.desired = "stopped"
        }
      })
    }
    if (!entry) return { status: "stopped" }
    entry.intentionalStop = true
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer)
      entry.restartTimer = null
    }
    if (entry.urlTimer) clearTimeout(entry.urlTimer)
    const pid = entry.pid
    if (pid && isPidAlive(pid)) await killPid(pid)
    entry.child = null
    entry.status = "stopped"
    await unlink(join(runDir, `${key.replace(":", "-")}.json`)).catch(() => {})
    return publicRun(key)
  }

  async function stopShare(id) {
    const share = store.findShare(id)
    if (share && share.mode === "custom") {
      // A custom share only lives through its tunnel. Stop the tunnel when no
      // other running share still needs it.
      const others = store
        .get()
        .shares.filter((s) => s.id !== id && s.mode === "custom" && s.custom.tunnelId === share.custom.tunnelId && s.desired === "running")
      await stopKey(keyOfShare(id))
      if (!others.length && share.custom.tunnelId) await stopKey(keyOfTunnel(share.custom.tunnelId))
      return { status: "stopped" }
    }
    return stopKey(keyOfShare(id))
  }

  async function stopTunnel(id) {
    const tunnel = store.findTunnel(id)
    if (!tunnel) throw new HttpError(404, "no such tunnel")
    return stopKey(keyOfTunnel(tunnel.id))
  }

  function scheduleRestart(key) {
    if (!store.get().settings.autoRestart || shuttingDown) return
    const entry = runRecord(key)
    if (!entry) return
    if (entry.restarts >= MAX_RESTARTS) {
      entry.status = "error"
      entry.error = `${entry.error || "cloudflared keeps exiting"} (gave up after ${MAX_RESTARTS} restarts)`
      return
    }
    const delay = [5000, 10000, 30000][entry.restarts] || 30000
    entry.restarts++
    entry.status = "restarting"
    entry.restartTimer = setTimeout(async () => {
      entry.restartTimer = null
      entry.intentionalStop = false
      try {
        const { kind, id } = splitKey(key)
        if (kind === "quick") {
          const share = store.findShare(id)
          if (share && share.desired === "running") await startQuick(share)
        } else {
          const tunnel = store.findTunnel(id)
          if (tunnel && tunnel.desired === "running") await startTunnel(tunnel.id)
        }
      } catch (e) {
        log(`restart of ${key} failed: ${errText(e)}`)
      }
    }, delay)
  }

  // --- shares ------------------------------------------------------------

  async function startShare(id) {
    const share = store.findShare(id)
    if (!share) throw new HttpError(404, "no such share")
    store.update((s) => {
      const sh = s.shares.find((x) => x.id === id)
      if (sh) sh.desired = "running"
    })
    if (share.mode === "quick") return startQuick(share)
    if (!share.custom.tunnelId) throw new HttpError(400, "this share has no tunnel yet; open it and pick a tunnel or let the plugin create one")
    const tunnel = store.findTunnel(share.custom.tunnelId)
    if (!tunnel) throw new HttpError(400, "the tunnel behind this share is gone")
    return startTunnel(tunnel.id)
  }

  async function restartShare(id) {
    await stopKey(id.startsWith("tunnel:") ? id : keyOfShare(id))
    await sleep(300)
    return startShare(id)
  }

  // --- autostart ---------------------------------------------------------

  function autostartCandidates() {
    const state = store.get()
    const out = []
    for (const t of state.tunnels) if (t.autostart) out.push({ kind: "tunnel", id: t.id, label: t.name })
    for (const s of state.shares) if (s.autostart) out.push({ kind: "share", id: s.id, label: s.label || s.target.url })
    return out
  }

  async function boot() {
    pending = autostartCandidates()
    const mode = store.get().settings.launchMode
    if (mode === "auto") {
      const list = pending
      pending = []
      for (const item of list) {
        try {
          if (item.kind === "tunnel") await startTunnel(item.id)
          else await startShare(item.id)
        } catch (e) {
          log(`autostart ${item.label} failed: ${errText(e)}`)
        }
      }
    } else if (mode === "off") {
      pending = []
    }
    return pending
  }

  async function decideAutostart(start) {
    const list = pendingAutostart()
    pending = []
    if (!start) {
      store.update((s) => {
        for (const t of s.tunnels) if (t.autostart) t.desired = "stopped"
        for (const sh of s.shares) if (sh.autostart) sh.desired = "stopped"
      })
      return { started: 0 }
    }
    let started = 0
    for (const item of list) {
      try {
        if (item.kind === "tunnel") await startTunnel(item.id)
        else await startShare(item.id)
        started++
      } catch (e) {
        log(`autostart ${item.label} failed: ${errText(e)}`)
      }
    }
    return { started }
  }

  function pendingAutostart() {
    // A share or tunnel can be deleted after boot, while the list is still in
    // memory; drop the ones that are gone so the banner does not offer to start
    // something that no longer exists.
    const state = store.get()
    const shares = new Set(state.shares.map((s) => s.id))
    const tunnels = new Set(state.tunnels.map((t) => t.id))
    pending = pending.filter((p) => (p.kind === "share" ? shares.has(p.id) : tunnels.has(p.id)))
    return pending
  }

  function statusMap() {
    const out = {}
    for (const [key] of runs) out[key] = publicRun(key)
    return out
  }

  async function shutdown() {
    shuttingDown = true
    for (const [key, entry] of runs) {
      if (entry.restartTimer) clearTimeout(entry.restartTimer)
      if (entry.urlTimer) clearTimeout(entry.urlTimer)
      if (entry.pid && isPidAlive(entry.pid)) await killPid(entry.pid)
      await unlink(join(runDir, `${key.replace(":", "-")}.json`)).catch(() => {})
    }
    runs.clear()
  }

  return {
    init,
    boot,
    decideAutostart,
    pendingAutostart,
    autostartCandidates,
    startShare,
    stopShare,
    restartShare,
    startTunnel,
    stopTunnel,
    stopKey,
    publicRun,
    statusMap,
    logs,
    tunnelRules,
    ensureConfig,
    shutdown,
    keys: { share: keyOfShare, tunnel: keyOfTunnel }
  }
}
