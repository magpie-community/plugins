import { readFileSync } from "node:fs"
import { createServer } from "node:net"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { openaiBase, loopbackUrl } from "./loopback.mjs"
import { colabError } from "./cli.mjs"

const BOOTSTRAP = join(dirname(fileURLToPath(import.meta.url)), "bootstrap.py")
const idleTimers = new Map()
const tunnels = new Map()

export const DEFAULT_IDLE_MINUTES = 15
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
  if (auth.engine === "attached" && auth.baseURL) return { session: null, attached: true }
  const name = auth.sessionName || profile.sessionName
  let listing
  try {
    listing = await cli.sessions(profile)
  } catch (error) {
    throw colabError(error.message || "colab sessions failed", { status: error.status ?? 503, code: error.code ?? "runtime_gone" })
  }
  if (!sessionAlive(listing, name)) {
    try {
      await cli.createSession(profile, { gpu: auth.gpu || "T4", name })
    } catch (error) {
      const quota = /quota|503|resource.?exhausted|rate.?limit/i.test(`${error.message}\n${error.stderr ?? ""}`)
      throw colabError(quota
        ? "Colab had no GPU/runtime for this account (quota or 503). Magpie can fail this account over to the next."
        : (error.message || "colab new failed"), {
        status: quota ? 503 : (error.status ?? 500),
        code: quota ? "gpu_quota" : "runtime_gone",
      })
    }
  }
  return { session: name, attached: false }
}

export async function ensureEngine(cli, profile, session, auth = {}) {
  if (auth.engine === "attached") return { port: VM_OPENAI, attached: true }
  const engine = auth.engine || "auto"
  const model = auth.modelFile || ""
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
    `os.environ['MAGPIE_COLAB_MODEL']=${JSON.stringify(model)}`,
    `os.environ['MAGPIE_COLAB_HOST']='127.0.0.1'`,
  ].join("\n")
  const started = await cli.exec(profile, session, `${envPreamble}\n${bootstrapSource()}`)
  const text = `${started.stdout}\n${started.stderr}`
  const ready = /MAGPIE_COLAB_READY\s+(\d+)/.exec(text)
  if (ready) return { port: Number(ready[1]), attached: false }
  throw colabError(`Colab runtime has no OpenAI-compatible server on 127.0.0.1:${VM_OPENAI}. ${text.slice(-400)}`, {
    status: 503,
    code: "engine_missing",
  })
}

export async function ensureTunnel(cli, profile, session, remotePort, auth = {}) {
  if (auth.baseURL) return openaiBase(auth.baseURL)
  if (typeof cli.openTunnel === "function") return openaiBase(await cli.openTunnel({ profile, session, remotePort, auth }))
  const localPort = auth.localPort || await freeLoopbackPort()
  const colabBin = cli.colabBin ?? "colab"
  const key = `${profile.slug}:${session}`
  const existing = tunnels.get(key)
  if (existing?.port === localPort && existing.child && existing.child.killed !== true) {
    return `http://127.0.0.1:${localPort}/v1`
  }
  existing?.child?.kill?.()
  // ProxyCommand is how official `colab ssh --proxy-mode` is meant to be used.
  // The local bind is 127.0.0.1 only — never 0.0.0.0. Paths are single-quoted
  // because ssh hands this string to `sh -c`.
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
  tunnels.set(key, { child, port: localPort })
  return `http://127.0.0.1:${localPort}/v1`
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
  const runtime = await ensureRuntime(cli, profile, auth)
  if (runtime.attached && auth.baseURL) return openaiBase(auth.baseURL)
  const engine = await ensureEngine(cli, profile, runtime.session, auth)
  const baseURL = await ensureTunnel(cli, profile, runtime.session, engine.port, auth)
  touchIdle(cli, profile, auth, runtime.session)
  return baseURL
}

export { idleTimers, tunnels }
