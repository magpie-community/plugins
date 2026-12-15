import { readFileSync } from "node:fs"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { openaiBase, loopbackUrl } from "./loopback.mjs"
import { colabError } from "./cli.mjs"
import { resolvePreset } from "./models.mjs"

const BOOTSTRAP = join(dirname(fileURLToPath(import.meta.url)), "bootstrap.py")
const idleTimers = new Map()
const tunnels = new Map()

export const DEFAULT_IDLE_MINUTES = 15
export const TUNNEL_WAIT_MS = 60_000
export const BOOTSTRAP_MS = 20 * 60_000
// Remote OpenAI-compatible listen port on the VM (127.0.0.1 only). Named
// so scripts/registry.mjs codePorts does not take it for a Magpie listen port.
export const VM_OPENAI = 8080

export function parseSessions(text) {
  const names = new Set()
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || /^no active/i.test(trimmed)) continue
    if (/^(name|session|id)\b/i.test(trimmed) || /^-+$/.test(trimmed)) continue
    const token = trimmed.split(/\s+/)[0]
    if (token && !/^https?:/i.test(token)) names.add(token)
  }
  return [...names]
}

export function parseUsage(text) {
  const src = String(text)
  const remaining = Number(/(?:balance|remaining|left)[^\d]*([\d.]+)/i.exec(src)?.[1]
    ?? /([\d.]+)\s*CU(?:s)?\b/i.exec(src)?.[1])
  const rate = Number(/(?:rate|burn)[^\d]*([\d.]+)/i.exec(src)?.[1])
  const windows = []
  if (Number.isFinite(remaining)) {
    windows.push({
      name: "Colab compute units",
      used: 0,
      limit: remaining,
      remaining,
      unit: "CU",
      display: `${remaining} CU remaining${Number.isFinite(rate) ? ` · ${rate} CU/h` : ""}`,
    })
  }
  return {
    plan: "Colab compute units",
    windows,
    ...(Number.isFinite(remaining) ? { balance: `${remaining} CU` } : {}),
    ...(Number.isFinite(rate) ? { note: `${rate} CU/h while a runtime is up` } : {}),
  }
}

export function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close((err) => err ? reject(err) : resolve(port))
    })
  })
}

export function bootstrapSource() {
  return readFileSync(BOOTSTRAP, "utf8")
}

// ssh runs ProxyCommand with the user's shell (`sh -c`). A colab binary or a
// --config path under `Application Support` / `John Smith` must stay one word.
export function shSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

export function proxyCommand({ colabBin, sessionsFile, session }) {
  return `${shSingleQuote(colabBin)} --auth adc --config ${shSingleQuote(sessionsFile)} ssh --proxy-mode -s ${shSingleQuote(session)}`
}

function sessionAlive(listing, name) {
  return parseSessions(listing).includes(name)
}

export async function ensureRuntime(cli, profile, auth = {}) {
  if (auth.engine === "attached" && auth.baseURL) return { session: null, attached: true, created: false }
  const name = auth.sessionName || profile.sessionName
  const gpu = resolvePreset(auth.model, auth).gpu
  let listing
  try {
    listing = await cli.sessions(profile)
  } catch (error) {
    throw colabError(error.message || "colab sessions failed", { status: error.status ?? 503, code: error.code ?? "runtime_gone" })
  }
  if (!sessionAlive(listing, name)) {
    try {
      await cli.createSession(profile, { gpu, name })
    } catch (error) {
      const quota = /quota|503|resource.?exhausted|rate.?limit/i.test(`${error.message}\n${error.stderr ?? ""}`)
      throw colabError(quota
        ? "Colab had no GPU/runtime for this account (quota or 503). Magpie can fail this account over to the next."
        : (error.message || "colab new failed"), {
        status: quota ? 503 : (error.status ?? 500),
        code: quota ? "gpu_quota" : "runtime_gone",
      })
    }
    return { session: name, attached: false, created: true }
  }
  return { session: name, attached: false, created: false }
}

export function engineEnv(auth = {}) {
  const resolved = resolvePreset(auth.model, auth)
  return {
    engine: resolved.engine,
    modelFile: resolved.modelFile,
    hfRepo: resolved.hfRepo,
    hfFile: resolved.hfFile,
    gpu: resolved.gpu,
  }
}

export async function ensureEngine(cli, profile, session, auth = {}) {
  if (auth.engine === "attached") return { port: VM_OPENAI, attached: true }
  const { engine, modelFile, hfRepo, hfFile } = engineEnv(auth)
  const probe = [
    "import json,urllib.request,sys",
    `url='http://127.0.0.1:${VM_OPENAI}/v1/models'`,
    "try:",
    "  r=urllib.request.urlopen(url,timeout=3)",
    "  print('MAGPIE_COLAB_READY', r.status)",
    "except Exception as e:",
    "  print('MAGPIE_COLAB_NEED_ENGINE', e)",
  ].join("\n")
  const probed = await cli.exec(profile, session, probe)
  const out = `${probed.stdout}\n${probed.stderr}`
  if (/MAGPIE_COLAB_READY/.test(out)) return { port: VM_OPENAI, attached: true }
  const envPreamble = [
    `import os`,
    `os.environ['MAGPIE_COLAB_ENGINE']=${JSON.stringify(engine)}`,
    `os.environ['MAGPIE_COLAB_PORT']='${VM_OPENAI}'`,
    `os.environ['MAGPIE_COLAB_MODEL']=${JSON.stringify(modelFile)}`,
    `os.environ['MAGPIE_COLAB_HF_REPO']=${JSON.stringify(hfRepo)}`,
    `os.environ['MAGPIE_COLAB_HF_FILE']=${JSON.stringify(hfFile)}`,
    `os.environ['MAGPIE_COLAB_HOST']='127.0.0.1'`,
  ].join("\n")
  // `colab exec` exits non-zero when the bootstrap does (and, before
  // google-colab-cli#293, after sys.exit(0) too). Its output still says why.
  const started = await cli.exec(profile, session, `${envPreamble}\n${bootstrapSource()}`, { timeoutMs: BOOTSTRAP_MS })
    .catch((error) => ({ stdout: error.stdout ?? "", stderr: `${error.stderr ?? ""}\n${error.message}` }))
  const text = `${started.stdout}\n${started.stderr}`
  const ready = /MAGPIE_COLAB_READY\s+(\d+)/.exec(text)
  if (ready) return { port: Number(ready[1]), attached: false }
  throw colabError(`Colab runtime has no OpenAI-compatible server on 127.0.0.1:${VM_OPENAI}. ${text.slice(-400)}`, {
    status: 503,
    code: "engine_missing",
  })
}

function tunnelLive(entry) {
  if (!entry?.child) return false
  if (entry.child.killed === true) return false
  if (entry.child.exitCode != null && entry.child.exitCode !== undefined) return false
  return true
}

function tunnelKey(profile, session) {
  return `${profile.slug}:${session}`
}

function dropTunnel(profile, session) {
  const key = tunnelKey(profile, session)
  const entry = tunnels.get(key)
  entry?.child?.kill?.()
  tunnels.delete(key)
}

export async function waitForTunnel(url, { child, timeoutMs = TUNNEL_WAIT_MS, fetchImpl = globalThis.fetch } = {}) {
  const deadline = Date.now() + timeoutMs
  let gone
  const markGone = (code) => { if (gone === undefined) gone = code ?? 1 }
  child?.once?.("exit", markGone)
  child?.once?.("close", markGone)
  child?.once?.("error", () => markGone(1))
  while (Date.now() < deadline) {
    if (gone !== undefined && gone !== 0) {
      throw colabError("Colab SSH tunnel exited before the local /v1 answered", { status: 409, code: "runtime_gone" })
    }
    try {
      const res = await fetchImpl(`${url}/models`, { signal: AbortSignal.timeout(1500), redirect: "error" })
      if (res?.ok) return url
    } catch {
      // proxy WebSocket is still coming up
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw colabError("Colab SSH tunnel did not answer on 127.0.0.1 before the deadline", { status: 409, code: "runtime_gone" })
}

export async function ensureTunnel(cli, profile, session, remotePort, auth = {}) {
  if (auth.baseURL) return openaiBase(auth.baseURL)
  if (typeof cli.openTunnel === "function") return openaiBase(await cli.openTunnel({ profile, session, remotePort, auth }))
  const colabBin = cli.colabBin ?? "colab"
  const key = tunnelKey(profile, session)
  const existing = tunnels.get(key)
  if (tunnelLive(existing)) {
    if (existing.ready) await existing.ready
    return existing.url
  }
  const localPort = existing?.port || auth.localPort || await freeLoopbackPort()
  // ProxyCommand is how official `colab ssh --proxy-mode` is meant to be used.
  // The local bind is 127.0.0.1 only — never a public address. Paths are
  // single-quoted because ssh hands this string to `sh -c`.
  const proxy = proxyCommand({ colabBin, sessionsFile: profile.sessionsFile, session })
  // StrictHostKeyChecking=no (and empty known-hosts files) is intentional, not
  // a leftover. Official google-colab-cli documents the same Host block: the
  // SSH name `root@colab-runtime` is a placeholder. The transport is
  // `colab ssh --proxy-mode`, which has already authenticated the runtime with
  // the Colab CLI's session token over its WebSocket bridge, so there is no
  // stable host key to pin — each VM is ephemeral. /dev/null keeps those keys
  // out of ~/.ssh/known_hosts.
  const child = cli.spawn("ssh", [
    "-N", "-T",
    "-o", "StrictHostKeyChecking=no",
    "-o", "UserKnownHostsFile=/dev/null",
    "-o", "GlobalKnownHostsFile=/dev/null",
    "-o", "ExitOnForwardFailure=yes",
    "-o", `ProxyCommand=${proxy}`,
    "-L", `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
    "root@colab-runtime",
  ], { env: cli.envBase, stdio: "ignore" })
  child.unref?.()
  child.on?.("error", () => {})
  const url = `http://127.0.0.1:${localPort}/v1`
  const fetchImpl = auth.fetchImpl ?? cli.fetchImpl ?? globalThis.fetch
  const ready = waitForTunnel(url, {
    child,
    timeoutMs: auth.tunnelWaitMs ?? TUNNEL_WAIT_MS,
    fetchImpl,
  }).catch((error) => {
    dropTunnel(profile, session)
    throw error
  })
  tunnels.set(key, { child, port: localPort, url, ready })
  await ready
  return url
}

export function touchIdle(cli, profile, auth, session) {
  const minutes = Number(auth.idleStopMinutes)
  const idle = Number.isFinite(minutes) ? minutes : DEFAULT_IDLE_MINUTES
  if (idle <= 0 || auth.engine === "attached" || !session) return
  const key = profile.slug
  const prev = idleTimers.get(key)
  if (prev) clearTimeout(prev)
  const timer = setTimeout(() => {
    idleTimers.delete(key)
    const tun = tunnels.get(`${profile.slug}:${session}`)
    tun?.child?.kill?.()
    tunnels.delete(`${profile.slug}:${session}`)
    cli.stopSession(profile, session).catch(() => {})
  }, idle * 60_000)
  timer.unref?.()
  idleTimers.set(key, timer)
}

export function clearIdle(profile) {
  const timer = idleTimers.get(profile.slug)
  if (timer) clearTimeout(timer)
  idleTimers.delete(profile.slug)
}

export async function ensureEndpoint(cli, profile, auth = {}) {
  if (auth.engine === "attached" && auth.baseURL) {
    loopbackUrl(auth.baseURL, { what: "attached endpoint" })
    return openaiBase(auth.baseURL)
  }
  let runtime
  try {
    runtime = await ensureRuntime(cli, profile, auth)
    if (runtime.attached && auth.baseURL) return openaiBase(auth.baseURL)
    if (!runtime.attached) touchIdle(cli, profile, auth, runtime.session)
    const engine = await ensureEngine(cli, profile, runtime.session, auth)
    const baseURL = await ensureTunnel(cli, profile, runtime.session, engine.port, auth)
    touchIdle(cli, profile, auth, runtime.session)
    return baseURL
  } catch (error) {
    if (runtime?.created && runtime.session) {
      clearIdle(profile)
      dropTunnel(profile, runtime.session)
      await cli.stopSession(profile, runtime.session).catch(() => {})
    }
    throw error
  }
}

export { idleTimers, tunnels }
