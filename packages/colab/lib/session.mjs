import { readFileSync } from "node:fs"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { openaiBase, loopbackUrl } from "./loopback.mjs"
import { colabError } from "./cli.mjs"
import { resolvePreset, runtimePreset } from "./models.mjs"

const BOOTSTRAP = join(dirname(fileURLToPath(import.meta.url)), "bootstrap.py")
// One entry per runtime, keyed by runtimeKey(profile, session).
const endpoints = new Map() // { up: Promise of the local /v1, baseURL once it is up }
const idleTimers = new Map()
const tunnels = new Map()

export const DEFAULT_IDLE_MINUTES = 15
export const TUNNEL_WAIT_MS = 60_000
export const BOOTSTRAP_MS = 20 * 60_000
export const FAIL_HOLD_MS = 60_000
export const HEARTBEAT_MS = 15_000
// Remote OpenAI-compatible listen port on the VM (127.0.0.1 only). Named
// so scripts/registry.mjs codePorts does not take it for a Magpie listen port.
export const VM_OPENAI = 18080

// `colab sessions` prints `[name] endpoint | Hardware: … | Variant: …` for
// each runtime (`[?]` for one this store has no name for), or
// `[colab] No active sessions found on server.`
export function parseSessions(text) {
  const names = []
  for (const line of String(text).split(/\r?\n/)) {
    const name = /^\[([^\]]+)\]\s.*\|\s*Hardware:/.exec(line.trim())?.[1]
    if (name) names.push(name)
  }
  return names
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

// One runtime per profile and preset, so l4-mid never lands on the T4 that
// t4-small started. `colab sessions` lists it under this name, so a restarted
// magpie finds it again.
export function runtimeSession(profile, preset) {
  return `${profile.sessionName}-${runtimePreset(preset)}`
}

function runtimeKey(profile, session) {
  return `${profile.dir}:${session}`
}

export function idleMs(auth = {}) {
  const minutes = Number(auth.idleStopMinutes)
  return (Number.isFinite(minutes) ? minutes : DEFAULT_IDLE_MINUTES) * 60_000
}

export function runtimeStateFile(profile, session) {
  return join(profile.dir, "runtimes", `${session}.json`)
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export async function markActive(cli, profile, session, idle) {
  if (idle <= 0) return
  const stateFile = runtimeStateFile(profile, session)
  try {
    await mkdir(join(profile.dir, "runtimes"), { recursive: true, mode: 0o700 })
    let state = {}
    try {
      state = JSON.parse(await readFile(stateFile, "utf8"))
    } catch {}
    let pid = Number(state.pid)
    const writeState = async (reaperPid) => {
      const tmp = `${stateFile}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
      await writeFile(tmp, `${JSON.stringify({ deadline: Date.now() + idle, pid: reaperPid })}\n`, { mode: 0o600 })
      await rename(tmp, stateFile)
    }
    await writeState(pidAlive(pid) ? pid : undefined)
    if (!pidAlive(pid) && typeof cli.spawnReaper === "function") {
      try {
        pid = cli.spawnReaper({
          stateFile,
          session,
          profile: {
            name: profile.name,
            cloudsdkConfig: profile.cloudsdkConfig,
            adcFile: profile.adcFile,
            sessionsFile: profile.sessionsFile,
          },
          colabBin: cli.colabBin,
        }) ?? pid
        await writeState(pid)
      } catch {}
    }
  } catch {}
}

export async function clearState(profile, session) {
  await rm(runtimeStateFile(profile, session), { force: true }).catch(() => {})
}

// "created" when this call ran `colab new`, "existing" when the runtime was up.
export async function ensureRuntime(cli, profile, session, auth = {}) {
  const gpu = resolvePreset(auth.model, auth).gpu
  let listing
  try {
    listing = await cli.sessions(profile)
  } catch (error) {
    throw colabError(error.message || "colab sessions failed", { status: error.status ?? 503, code: error.code ?? "runtime_gone" })
  }
  if (parseSessions(listing).includes(session)) return "existing"
  try {
    await cli.createSession(profile, { gpu, name: session })
  } catch (error) {
    const quota = /quota|503|resource.?exhausted|rate.?limit/i.test(`${error.message}\n${error.stderr ?? ""}`)
    throw colabError(quota
      ? "Colab had no GPU/runtime for this account (quota or 503). Magpie can fail this account over to the next."
      : (error.message || "colab new failed"), {
      status: quota ? 503 : (error.status ?? 500),
      code: quota ? "gpu_quota" : "runtime_gone",
    })
  }
  return "created"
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
  throw colabError(`Colab runtime has no OpenAI-compatible server on 127.0.0.1:${VM_OPENAI}. ${text.slice(-2000)}`, {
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

function dropTunnel(profile, session) {
  const key = runtimeKey(profile, session)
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
  const key = runtimeKey(profile, session)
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

// The idle stop counts from the last request. It stops the runtime and
// forgets its endpoint, so the next request brings up a new one.
export function touchIdle(cli, profile, auth, session) {
  const idle = idleMs(auth)
  if (idle <= 0 || auth.engine === "attached" || !session) return
  void markActive(cli, profile, session, idle)
  const key = runtimeKey(profile, session)
  clearTimeout(idleTimers.get(key))
  const timer = setTimeout(() => {
    idleTimers.delete(key)
    endpoints.delete(key)
    dropTunnel(profile, session)
    void clearState(profile, session).then(() => cli.stopSession(profile, session).catch(() => {}))
  }, idle)
  timer.unref?.()
  idleTimers.set(key, timer)
}

export function clearIdle(profile, session) {
  const key = runtimeKey(profile, session)
  clearTimeout(idleTimers.get(key))
  idleTimers.delete(key)
}

async function bringUp(cli, profile, session, auth) {
  // Installing an engine and downloading weights can take minutes. That is
  // not idle time, so the idle stop waits until the endpoint is up.
  clearIdle(profile, session)
  let runtime
  let heartbeat
  const idle = idleMs(auth)
  try {
    runtime = await ensureRuntime(cli, profile, session, auth)
    if (idle > 0 && auth.engine !== "attached") {
      await markActive(cli, profile, session, idle)
      heartbeat = setInterval(() => void markActive(cli, profile, session, idle), auth.heartbeatMs ?? HEARTBEAT_MS)
      heartbeat.unref?.()
    }
    const engine = await ensureEngine(cli, profile, session, auth)
    return await ensureTunnel(cli, profile, session, engine.port, auth)
  } catch (error) {
    clearInterval(heartbeat)
    if (runtime === "created") {
      // Nothing else knows about the VM this call started.
      await clearState(profile, session)
      dropTunnel(profile, session)
      await cli.stopSession(profile, session).catch(() => {})
    } else if (runtime === "existing") {
      touchIdle(cli, profile, auth, session)
    }
    throw error
  } finally {
    clearInterval(heartbeat)
  }
}

// auth.model is the preset (index.mjs settles it). Requests that arrive while
// that runtime comes up wait for the same bring-up: a second `colab new -s`
// would start another VM and leave the first one running unseen.
export async function ensureEndpoint(cli, profile, auth = {}) {
  if (auth.engine === "attached" && auth.baseURL) {
    loopbackUrl(auth.baseURL, { what: "attached endpoint" })
    return openaiBase(auth.baseURL)
  }
  const session = runtimeSession(profile, auth.model)
  const key = runtimeKey(profile, session)
  let entry = endpoints.get(key)
  if (!entry) {
    entry = { up: bringUp(cli, profile, session, auth) }
    endpoints.set(key, entry)
    entry.up.then((baseURL) => { entry.baseURL = baseURL }, () => {
      const hold = Number(auth.failHoldMs)
      const timer = setTimeout(() => {
        if (endpoints.get(key) === entry) endpoints.delete(key)
      }, Number.isFinite(hold) ? hold : FAIL_HOLD_MS)
      timer.unref?.()
    })
  }
  const baseURL = await entry.up
  touchIdle(cli, profile, auth, session)
  return baseURL
}

// The local /v1 of a runtime that is already up, without starting one or
// pushing back its idle stop.
export function cachedEndpoint(profile, preset) {
  return endpoints.get(runtimeKey(profile, runtimeSession(profile, preset)))?.baseURL
}

// A request found the tunnel closed, so the next one checks the runtime again.
export function forgetEndpoint(profile, preset) {
  endpoints.delete(runtimeKey(profile, runtimeSession(profile, preset)))
}

export { endpoints, idleTimers, tunnels }
