import { forgetMadeSession, recordMadeSession, winCmdSpawnSpec } from "./session-ledger.mjs"
import { ownOpencodePath } from "./install.mjs"
import { BRIDGE_INFO } from "./bridge-info.mjs"
import { workDirNote } from "./history.mjs"
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  accountEnv,
  accountsDir,
  isKeptProfileId,
  isValidProfileId,
  currentAccount,
  currentAccountEnv,
  GOOGLE_PLAN_INTEGRATION_ID,
  parseExportedCredentials,
} from "./accounts.mjs"

const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/

export const GOOGLE_PLAN_PREFIX = "google-ai-plan/"
export const LIGHTWEIGHT_OPENCODE_ENV = Object.freeze({
  OPENCODE_DISABLE_FILEWATCHER: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
})

export const FALLBACK_MODELS = [
  {
    id: "gemini-helium",
    acpId: "google-ai-plan/gemini-helium",
    name: "Gemini Helium",
    efforts: ["minimal", "low", "medium", "high", "xhigh"],
    defaultEffort: "high",
  },
  {
    id: "gemini-4-hydrogen",
    acpId: "google-ai-plan/gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
  },
  {
    id: "gemini-4-neon",
    acpId: "google-ai-plan/gemini-4-neon",
    name: "Gemini 4 Neon",
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
  },
  {
    id: "gemini-4-carbon",
    acpId: "google-ai-plan/gemini-4-carbon",
    name: "Gemini 4 Carbon",
    efforts: ["low", "medium", "high"],
    defaultEffort: "high",
  },
  {
    id: "gemini-3.5-flash-lite",
    acpId: "google-ai-plan/gemini-3.5-flash-lite",
    name: "Gemini 3.5 Flash-Lite",
    efforts: ["minimal", "low", "medium", "high"],
    defaultEffort: "high",
  },
  {
    id: "gemini-flash-lite-latest",
    acpId: "google-ai-plan/gemini-flash-lite-latest",
    name: "Gemini Flash-Lite Latest",
    efforts: ["minimal", "low", "medium", "high"],
    defaultEffort: "high",
  },
]

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_RE, "")
}

export function cleanModelName(rawName, shortId) {
  const text = String(rawName ?? "").trim()
  if (!text) return shortId
  const slash = text.indexOf(" / ")
  if (slash >= 0) return text.slice(slash + 3).trim() || shortId
  return text
}

export function formatRpcError(rpcError) {
  if (!rpcError || typeof rpcError !== "object") return String(rpcError || "ACP error")
  const parts = []
  if (typeof rpcError.message === "string" && rpcError.message.trim()) {
    parts.push(rpcError.message.trim())
  }
  const data = rpcError.data
  if (typeof data === "string" && data.trim()) {
    if (!parts.includes(data.trim())) parts.push(data.trim())
  } else if (data && typeof data === "object") {
    const detail = data.message || data.details || data.error
    if (typeof detail === "string" && detail.trim()) {
      if (!parts.includes(detail.trim())) parts.push(detail.trim())
    } else {
      try {
        const raw = JSON.stringify(data)
        if (raw && raw !== "{}") parts.push(raw)
      } catch {}
    }
  }
  return parts.join(": ") || "ACP error"
}

export function resolveCmdShim(shimPath, platform = process.platform) {
  if (!shimPath || platform !== "win32") return shimPath
  if (!/\.(?:cmd|bat)$/i.test(shimPath)) return shimPath
  let body = ""
  try {
    body = fs.readFileSync(shimPath, "utf8")
  } catch {
    return shimPath
  }
  const dir = path.dirname(shimPath)
  const dp0 = dir.endsWith(path.sep) ? dir : dir + path.sep
  const normalizeTarget = raw => {
    const expanded = raw.replace(/%~dp0[\\/]?/gi, dp0)
    return path.resolve(path.sep === "/" ? expanded.replace(/\\/g, "/") : expanded)
  }
  const exeMatches = [...body.matchAll(/"([^"\r\n]*opencode\.exe)"/gi)]
  for (const m of exeMatches) {
    const candidate = normalizeTarget(m[1])
    if (fs.existsSync(candidate)) return candidate
  }
  const unquoted = [...body.matchAll(/([^\s"'\r\n]*opencode\.exe)/gi)]
  for (const m of unquoted) {
    const candidate = normalizeTarget(m[1])
    if (fs.existsSync(candidate)) return candidate
  }
  return shimPath
}

function isWinUnsupportedShim(filePath) {
  if (/\.ps1$/i.test(filePath)) return true
  if (/\.[^\\/]+$/.test(path.basename(filePath))) return false
  let fd
  try {
    fd = fs.openSync(filePath, "r")
    const buf = Buffer.alloc(64)
    const n = fs.readSync(fd, buf, 0, buf.length, 0)
    if (n >= 2 && buf[0] === 0x23 && buf[1] === 0x21) {
      // Extensionless POSIX shebang script (e.g. pnpm/npm `#!/bin/sh` shim on Windows)
      return true
    }
  } catch {
    return false
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch {}
    }
  }
  return false
}

const CLI_CACHE_TTL_MS = 60_000
const CLI_NEGATIVE_CACHE_TTL_MS = 5_000
let cliPathCache = { key: "", checkedAt: 0, value: null }

export function invalidateOpencodeCliCache() {
  cliPathCache = { key: "", checkedAt: 0, value: null }
}

function cliCacheKey() {
  return [
    process.platform,
    process.env.OPENCODE_ACP_BIN || "",
    process.env.OPENCODE_BIN || "",
    process.env.OPENCODE_ACP_NO_SYSTEM_BIN || "",
    process.env.PATH || process.env.Path || "",
    process.env.LOCALAPPDATA || "",
    process.env.APPDATA || "",
    process.env.XDG_DATA_HOME || "",
    os.homedir(),
  ].join("\0")
}

function isExistingFile(filePath) {
  if (!filePath) return false
  try {
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function pickResolvedCandidate(candidates, platform = process.platform) {
  for (const raw of candidates) {
    if (!isExistingFile(raw)) continue
    if (platform === "win32" && isWinUnsupportedShim(raw)) {
      const siblingExe = `${raw}.exe`
      if (isExistingFile(siblingExe)) return siblingExe
      const siblingCmd = `${raw}.cmd`
      if (isExistingFile(siblingCmd)) {
        const resolvedSibling = resolveCmdShim(siblingCmd, platform)
        if (isExistingFile(resolvedSibling) && !/\.(?:cmd|bat|ps1)$/i.test(resolvedSibling)) {
          return resolvedSibling
        }
      }
      continue
    }
    const resolved = resolveCmdShim(raw, platform)
    if (isExistingFile(resolved) && (platform !== "win32" || !/\.(?:cmd|bat|ps1)$/i.test(resolved))) {
      return resolved
    }
  }
  for (const raw of candidates) {
    if (!isExistingFile(raw)) continue
    if (platform === "win32") {
      if (isWinUnsupportedShim(raw)) {
        const siblingCmd = `${raw}.cmd`
        if (isExistingFile(siblingCmd)) {
          try {
            const body = fs.readFileSync(siblingCmd, "utf8")
            if (!(/opencode\.exe/i.test(body) && resolveCmdShim(siblingCmd, platform) === siblingCmd)) {
              return siblingCmd
            }
          } catch {}
        }
        continue
      }
      if (/\.(?:cmd|bat)$/i.test(raw)) {
        try {
          const body = fs.readFileSync(raw, "utf8")
          if (/opencode\.exe/i.test(body) && resolveCmdShim(raw, platform) === raw) {
            continue
          }
        } catch {}
      }
    }
    return raw
  }
  return null
}

export function findOpencodeCli() {
  const key = cliCacheKey()
  const now = Date.now()
  if (cliPathCache.key === key) {
    if (cliPathCache.value && now - cliPathCache.checkedAt < CLI_CACHE_TTL_MS && fs.existsSync(cliPathCache.value)) {
      return cliPathCache.value
    }
    if (cliPathCache.value === null && cliPathCache.checkedAt > 0 && now - cliPathCache.checkedAt < CLI_NEGATIVE_CACHE_TTL_MS) {
      return null
    }
  }

  // Fast path: check explicit env overrides before spawning where.exe/which.
  const explicit = []
  if (process.env.OPENCODE_ACP_BIN) explicit.push(process.env.OPENCODE_ACP_BIN)
  if (process.env.OPENCODE_BIN) explicit.push(process.env.OPENCODE_BIN)
  if (explicit.length > 0) {
    const pickedExplicit = pickResolvedCandidate(explicit)
    if (pickedExplicit) {
      cliPathCache = { key, checkedAt: now, value: pickedExplicit }
      return pickedExplicit
    }
  }

  const candidates = [...explicit]
  if (process.platform === "win32") {
    try {
      const out = execFileSync("where.exe", ["opencode"], {
        encoding: "utf8",
        timeout: 3000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      })
      for (const line of out.split(/\r?\n/)) {
        const p = line.trim()
        if (p) candidates.push(p)
      }
    } catch {}

    const home = os.homedir()
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local")
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming")
    candidates.push(
      path.join(home, ".opencode", "bin", "opencode.exe"),
      path.join(localAppData, "pnpm", "bin", "opencode.cmd"),
      path.join(localAppData, "pnpm", "opencode.cmd"),
      path.join(appData, "npm", "opencode.cmd"),
      path.join(localAppData, "Programs", "opencode", "opencode.exe"),
      // the copy the plugin installed itself (install.mjs), last: an
      // opencode the user installed wins
      ownOpencodePath(),
    )
  } else {
    try {
      const out = execFileSync("which", ["opencode"], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      })
      for (const line of out.split(/\r?\n/)) {
        const p = line.trim()
        if (p) candidates.push(p)
      }
    } catch {}
    const home = os.homedir()
    candidates.push(
      path.join(home, ".opencode", "bin", "opencode"),
      path.join(home, ".local", "bin", "opencode"),
      path.join(home, ".local", "share", "pnpm", "opencode"),
    )
    if (process.env.OPENCODE_ACP_NO_SYSTEM_BIN !== "1") {
      candidates.push("/usr/local/bin/opencode", "/opt/homebrew/bin/opencode")
    }
    // the copy the plugin installed itself (install.mjs), last
    candidates.push(ownOpencodePath())
  }

  const found = pickResolvedCandidate(candidates)
  cliPathCache = { key, checkedAt: now, value: found }
  return found
}


function withProxyScheme(value, defaultScheme = "http") {
  const trimmed = String(value ?? "").trim()
  if (!trimmed) return ""
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed
  return `${defaultScheme}://${trimmed}`
}

export function parseWinSystemProxy(regOutput) {
  const text = String(regOutput ?? "")
  const enableMatch = /^\s*ProxyEnable\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)\s*$/m.exec(text)
  if (!enableMatch) return null
  const rawEnable = enableMatch[1]
  const enabled = rawEnable.toLowerCase().startsWith("0x")
    ? Number.parseInt(rawEnable.slice(2), 16)
    : Number.parseInt(rawEnable, 10)
  if (enabled !== 1) return null

  const serverMatch = /^\s*ProxyServer\s+REG_SZ\s+(.+?)\s*$/m.exec(text)
  if (!serverMatch) return null
  const rawServer = serverMatch[1].trim()
  if (!rawServer) return null

  let httpProxy = ""
  let httpsProxy = ""
  if (rawServer.includes("=")) {
    const map = {}
    for (const part of rawServer.split(";")) {
      const eq = part.indexOf("=")
      if (eq <= 0) continue
      const proto = part.slice(0, eq).trim().toLowerCase()
      const addr = part.slice(eq + 1).trim()
      if (!addr) continue
      map[proto] = withProxyScheme(addr, proto.startsWith("socks") ? "socks5" : "http")
    }
    httpProxy = map.http || map.https || map.socks || ""
    httpsProxy = map.https || map.http || map.socks || ""
  } else {
    const url = withProxyScheme(rawServer, "http")
    httpProxy = url
    httpsProxy = url
  }

  if (!httpProxy && !httpsProxy) return null
  const overrideMatch = /^\s*ProxyOverride\s+REG_SZ\s+(.+?)\s*$/m.exec(text)
  const extraNoProxy = overrideMatch
    ? overrideMatch[1]
        .split(";")
        .map(s => s.trim())
        .filter(s => s && s.toLowerCase() !== "<local>")
    : []
  const noProxySet = new Set([...extraNoProxy, "127.0.0.1", "localhost", "::1"])
  return {
    httpProxy,
    httpsProxy,
    noProxy: [...noProxySet].join(","),
  }
}

const WIN_PROXY_CACHE_TTL_MS = 120_000
let winProxyCache = { checkedAt: 0, value: null, refreshing: false }

function hasExplicitProxyConfig(env) {
  const src = env || process.env
  return Boolean(
    src.OPENCODE_ACP_NO_SYSTEM_PROXY === "1"
    || src.HTTPS_PROXY || src.https_proxy
    || src.HTTP_PROXY || src.http_proxy
    || src.ALL_PROXY || src.all_proxy
  )
}

function refreshWinSystemProxyAsync() {
  if (process.platform !== "win32" || winProxyCache.refreshing) return
  winProxyCache.refreshing = true
  execFile(
    "reg.exe",
    ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
    {
      encoding: "utf8",
      timeout: 1500,
      windowsHide: true,
    },
    (err, stdout) => {
      winProxyCache = {
        checkedAt: Date.now(),
        value: err ? null : parseWinSystemProxy(stdout),
        refreshing: false,
      }
    },
  )
}

export function warmWinSystemProxy(env = process.env) {
  if (process.platform !== "win32" || hasExplicitProxyConfig(env)) return
  if (winProxyCache.checkedAt === 0 || Date.now() - winProxyCache.checkedAt >= WIN_PROXY_CACHE_TTL_MS) {
    refreshWinSystemProxyAsync()
  }
}

function detectWinSystemProxy() {
  if (process.platform !== "win32") return null
  const now = Date.now()
  if (winProxyCache.checkedAt > 0) {
    if (now - winProxyCache.checkedAt >= WIN_PROXY_CACHE_TTL_MS) {
      refreshWinSystemProxyAsync()
    }
    return winProxyCache.value
  }
  let parsed = null
  try {
    const out = execFileSync(
      "reg.exe",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
      {
        encoding: "utf8",
        timeout: 1500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    )
    parsed = parseWinSystemProxy(out)
  } catch {}
  winProxyCache = { checkedAt: now, value: parsed, refreshing: false }
  return parsed
}

export function applySystemProxyEnv(baseEnv, proxy) {
  if (!proxy) return baseEnv
  const src = baseEnv || process.env
  if (hasExplicitProxyConfig(src)) return baseEnv
  const env = { ...src }
  if (proxy.httpProxy) {
    env.HTTP_PROXY = proxy.httpProxy
    env.http_proxy = proxy.httpProxy
  }
  if (proxy.httpsProxy) {
    env.HTTPS_PROXY = proxy.httpsProxy
    env.https_proxy = proxy.httpsProxy
  }
  if (!env.NO_PROXY && !env.no_proxy) {
    env.NO_PROXY = proxy.noProxy
    env.no_proxy = proxy.noProxy
  }
  return env
}

export function applyLightweightOpencodeEnv(baseEnv = process.env, platform = process.platform) {
  const env = { ...(baseEnv || process.env) }
  const existingUpper = platform === "win32"
    ? new Set(Object.keys(env).map(key => key.toUpperCase()))
    : null
  for (const [key, value] of Object.entries(LIGHTWEIGHT_OPENCODE_ENV)) {
    const present = existingUpper ? existingUpper.has(key.toUpperCase()) : env[key] !== undefined
    if (!present) {
      env[key] = value
      existingUpper?.add(key.toUpperCase())
    }
  }
  return env
}

const LOOPBACK_NO_PROXY_ENTRIES = ["127.0.0.1", "localhost", "::1"]

export function ensureLoopbackNoProxy(baseEnv = process.env, platform = process.platform) {
  const env = { ...(baseEnv || process.env) }
  const existingKeys = platform === "win32"
    ? Object.keys(env).filter(k => k.toUpperCase() === "NO_PROXY")
    : ["NO_PROXY", "no_proxy"].filter(k => env[k] !== undefined)

  const seen = new Set()
  const entries = []
  let hasWildcard = false

  for (const key of existingKeys) {
    const raw = String(env[key] ?? "")
    for (const part of raw.split(",")) {
      const trimmed = part.trim()
      if (!trimmed) continue
      if (trimmed === "*") {
        hasWildcard = true
      }
      const lower = trimmed.toLowerCase()
      if (!seen.has(lower)) {
        seen.add(lower)
        entries.push(trimmed)
      }
    }
  }

  if (!hasWildcard) {
    for (const host of LOOPBACK_NO_PROXY_ENTRIES) {
      if (!seen.has(host)) {
        seen.add(host)
        entries.push(host)
      }
    }
  }

  const merged = hasWildcard ? "*" : entries.join(",")
  if (platform === "win32") {
    if (existingKeys.length > 0) {
      for (const key of existingKeys) env[key] = merged
    } else {
      env.NO_PROXY = merged
    }
  } else {
    env.NO_PROXY = merged
    env.no_proxy = merged
  }
  return env
}

export function spawnOpencode(cliPath, args, opts = {}) {
  const { accountEnv: useAccountEnv = true, ...restOpts } = opts
  const scopedEnv = useAccountEnv
    ? currentAccountEnv(restOpts.env || process.env)
    : (restOpts.env || process.env)
  const lightEnv = applyLightweightOpencodeEnv(scopedEnv, process.platform)
  const posixDetached = process.platform !== "win32" && restOpts.detached === undefined ? { detached: true } : {}
  if (/\.(?:mjs|cjs|js)$/i.test(cliPath)) {
    const scriptEnv = ensureLoopbackNoProxy(lightEnv, process.platform)
    return spawn(process.execPath, [cliPath, ...args], {
      ...posixDetached,
      ...restOpts,
      env: scriptEnv,
      windowsHide: true,
    })
  }
  const proxyEnv = process.platform === "win32" && !hasExplicitProxyConfig(lightEnv)
    ? applySystemProxyEnv(lightEnv, detectWinSystemProxy())
    : lightEnv
  const env = ensureLoopbackNoProxy(proxyEnv, process.platform)
  const spawnOpts = { ...posixDetached, ...restOpts, env }
  const spec = winCmdSpawnSpec(cliPath, args, process.platform, env)
  return spawn(spec.file, spec.args, { ...spawnOpts, windowsHide: true, ...spec.options })
}

export function parseAuthList(stdout) {
  const clean = stripAnsi(stdout)
  const lines = clean.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const entries = []
  for (const line of lines) {
    if (/^[┌├└│─\s]+$/.test(line)) continue
    if (/^provider\b/i.test(line) && /\bstatus\b/i.test(line)) continue
    if (/\b(?:no\s+credentials|not\s+(?:connected|logged|signed|stored|configured)|0\s+credentials)\b/i.test(line)) continue
    const stored = /\b(stored|connected|oauth|api)\b/i.test(line)
    if (!stored) continue
    const emailMatch = EMAIL_RE.exec(line)
    entries.push({
      line,
      email: emailMatch ? emailMatch[0] : "",
      isGooglePlan: /google|ai\s*plan|\bplan\b/i.test(line),
    })
  }
  const google = entries.find(e => e.isGooglePlan) || entries.find(e => e.email) || entries[0] || null
  return {
    signedIn: entries.length > 0,
    email: google?.email || "",
    credentialId: "",
    accounts: entries.map(e => ({
      id: "",
      label: e.email || e.line,
      email: e.email,
      method: "",
      isGooglePlan: e.isGooglePlan,
    })),
    entries,
    raw: clean.trim(),
  }
}

export function parseAuthListJson(stdout) {
  const clean = stripAnsi(stdout).trim()
  if (!clean.startsWith("[")) return null
  let parsed
  try {
    parsed = JSON.parse(clean)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null

  const accounts = []
  const entries = []
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue
    const id = String(item.id || "").trim()
    const name = String(item.name || "").trim()
    const isGooglePlan = id === GOOGLE_PLAN_INTEGRATION_ID || /google\s*ai\s*plan/i.test(name)
    if (!isGooglePlan) continue
    const connections = Array.isArray(item.connections) ? item.connections : []
    for (const conn of connections) {
      if (!conn || typeof conn !== "object") continue
      const label = String(conn.label || "").trim()
      const emailMatch = EMAIL_RE.exec(label)
      const email = emailMatch ? emailMatch[0] : ""
      const credId = String(conn.id || "").trim()
      const method = String(conn.method || conn.type || "").trim()
      accounts.push({
        id: credId,
        label: label || email || credId,
        email,
        method,
        isGooglePlan: true,
      })
      entries.push({
        line: `${name || id} ${label || credId} ${method}`.trim(),
        email,
        credentialId: credId,
        isGooglePlan: true,
      })
    }
  }

  const primary = accounts.find(a => a.email) || accounts[0] || null
  return {
    signedIn: accounts.length > 0,
    email: primary?.email || "",
    credentialId: primary?.id || "",
    accounts,
    entries,
    raw: clean,
  }
}

function runOpencodeCapture(cliPath, args, { timeoutMs = 10_000, input = null, env = undefined, accountEnv = true, signal } = {}) {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve({ code: null, stdout: "", stderr: "", error: "Aborted" })
      return
    }
    let stdout = ""
    let stderr = ""
    let settled = false
    const child = spawnOpencode(cliPath, args, {
      ...(env ? { env } : {}),
      accountEnv,
      stdio: [input != null ? "pipe" : "ignore", "pipe", "pipe"],
    })
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
      resolve(result)
    }
    const timer = setTimeout(() => {
      void killProcessTree(child.pid)
      finish({ code: null, stdout, stderr, timedOut: true, error: `opencode ${args.slice(0, 2).join(" ")} timed out` })
    }, timeoutMs)
    timer.unref?.()
    const abort = async () => {
      await killProcessTree(child.pid)
      finish({ code: null, stdout, stderr, error: "Aborted" })
    }
    signal?.addEventListener("abort", abort, { once: true })

    child.stdout?.setEncoding("utf8")
    child.stderr?.setEncoding("utf8")
    child.stdout?.on("data", chunk => { stdout += chunk })
    child.stderr?.on("data", chunk => { stderr = (stderr + chunk).slice(-16_384) })
    child.stdin?.on("error", () => {})
    child.on("error", err => finish({ code: null, stdout, stderr, timedOut: false, error: err.message }))
    child.on("close", code => {
      finish({ code, stdout, stderr, timedOut: false, error: "" })
    })
    if (input != null && child.stdin) {
      try {
        child.stdin.write(input)
        child.stdin.end()
      } catch {}
    }
  })
}

export async function probeAuth(cliPath, { timeoutMs = 10_000, standalone = true, signal } = {}) {
  if (!cliPath) {
    return { signedIn: false, email: "", credentialId: "", accounts: [], entries: [], error: "opencode CLI not found on this machine" }
  }
  const jsonArgs = ["auth", "list", "--format", "json", ...(standalone ? ["--standalone"] : [])]
  const res = await runOpencodeCapture(cliPath, jsonArgs, { timeoutMs, signal })
  if (res.error) {
    return { signedIn: false, email: "", credentialId: "", accounts: [], entries: [], error: res.error }
  }
  const parsedJson = parseAuthListJson(res.stdout)
  if (parsedJson) return parsedJson

  const parsedTextDirect = parseAuthList(res.stdout)
  if (parsedTextDirect.signedIn) return parsedTextDirect

  const combined = `${res.stderr}\n${res.stdout}`
  if (res.code !== 0 && /unrecognized|unknown (?:flag|option|argument)|invalid.*format|unexpected/i.test(combined)) {
    const fallback = await runOpencodeCapture(cliPath, ["auth", "list"], { timeoutMs, signal })
    if (fallback.error) {
      return { signedIn: false, email: "", credentialId: "", accounts: [], entries: [], error: fallback.error }
    }
    const parsed = parseAuthList(fallback.stdout)
    if (!parsed.signedIn && fallback.code !== 0 && fallback.stderr.trim()) {
      return { ...parsed, error: stripAnsi(fallback.stderr).trim() }
    }
    return parsed
  }

  if (!parsedTextDirect.signedIn && res.code !== 0 && res.stderr.trim()) {
    return { ...parsedTextDirect, error: stripAnsi(res.stderr).trim() }
  }
  return parsedTextDirect
}

export async function exportGoogleCredentials(cliPath, { timeoutMs = 15_000, standalone = true, signal } = {}) {
  if (!cliPath) return { ok: false, credentials: [], error: "opencode CLI not found on this machine" }
  const args = ["auth", "export", GOOGLE_PLAN_INTEGRATION_ID, ...(standalone ? ["--standalone"] : [])]
  const res = await runOpencodeCapture(cliPath, args, { timeoutMs, signal })
  if (res.error) return { ok: false, credentials: [], error: res.error }
  if (res.code !== 0) {
    const errText = stripAnsi(res.stderr || res.stdout).trim()
    return { ok: false, credentials: [], error: errText || `opencode auth export exited (${res.code})` }
  }
  const credentials = parseExportedCredentials(res.stdout)
  return { ok: true, credentials }
}

export async function importCredentials(cliPath, credentials, { timeoutMs = 20_000, standalone = true, signal } = {}) {
  if (!cliPath) return { ok: false, error: "opencode CLI not found on this machine" }
  const payload = Array.isArray(credentials) ? credentials : [credentials]
  if (payload.length === 0) return { ok: false, error: "No credentials provided to import" }
  const args = ["auth", "import", ...(standalone ? ["--standalone"] : [])]
  const res = await runOpencodeCapture(cliPath, args, {
    timeoutMs,
    input: JSON.stringify(payload),
    signal,
  })
  if (res.error) return { ok: false, error: res.error }
  if (res.code !== 0) {
    const errText = stripAnsi(res.stderr || res.stdout).trim()
    return { ok: false, error: errText || `opencode auth import exited (${res.code})` }
  }
  return { ok: true }
}

export async function killProcessTree(pid) {
  if (!pid) return
  if (process.platform === "win32") {
    await new Promise(resolve => {
      try {
        const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        })
        const timer = setTimeout(() => {
          try { killer.kill() } catch {}
          resolve()
        }, 5000)
        timer.unref?.()
        killer.on("error", () => {
          clearTimeout(timer)
          resolve()
        })
        killer.on("close", () => {
          clearTimeout(timer)
          resolve()
        })
      } catch {
        resolve()
      }
    })
    return
  }
  try {
    process.kill(-pid, "SIGKILL")
  } catch {}
  try {
    process.kill(pid, "SIGKILL")
  } catch {}
}

export function killProcessTreeSync(pid) {
  if (!pid) return
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 5000,
      })
    } catch {}
    return
  }
  try {
    process.kill(-pid, "SIGKILL")
  } catch {}
  try {
    process.kill(pid, "SIGKILL")
  } catch {}
}

export async function removeDirSafe(dirPath) {
  if (!dirPath) return
  try {
    await fs.promises.rm(dirPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  } catch {}
}

const SLEEP_ARRAY = typeof SharedArrayBuffer === "function"
  ? new Int32Array(new SharedArrayBuffer(4))
  : null

function sleepSync(ms) {
  if (SLEEP_ARRAY) {
    try {
      Atomics.wait(SLEEP_ARRAY, 0, 0, ms)
      return
    } catch {}
  }
  const until = Date.now() + ms
  while (Date.now() < until) {}
}

export function removeDirSyncSafe(dirPath, retries = 6) {
  if (!dirPath) return
  for (let i = 0; i <= retries; i++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 })
      return
    } catch {
      if (i === retries) return
      sleepSync(40)
    }
  }
}

export function createIsolatedWorkspace(systemPrompt = "", callerWorkDir = "", { model = "" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-google-ai-plan-"))
  const config = {
    $schema: "https://opencode.ai/config.json",
    ...(model ? { model } : {}),
    lsp: false,
    formatter: false,
    permission: {
      "*": "deny",
      "bridge*": "allow",
    },
    agent: {
      build: {
        prompt: [systemPrompt || "You are a helpful AI assistant. Follow the user's instructions accurately and use any declared tools when needed.", callerWorkDir && workDirNote(callerWorkDir)].filter(Boolean).join("\n\n"),
      },
    },
  }
  try {
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify(config), { mode: 0o600 })
  } catch (error) {
    removeDirSyncSafe(dir)
    throw error
  }
  return dir
}

export async function probeAcpCatalog(cliPath, { timeoutMs = 20_000, signal } = {}) {
  if (!cliPath) throw new Error("opencode CLI not found")
  if (signal?.aborted) throw new Error("Aborted")
  const workDir = createIsolatedWorkspace("Catalog probe")
  let child
  try {
    child = spawnOpencode(cliPath, ["acp"], {
      cwd: workDir,
      stdio: ["pipe", "pipe", "pipe"],
    })
  } catch (error) {
    await removeDirSafe(workDir)
    throw error
  }
  child.stdin?.on("error", () => {})

  let buf = ""
  const waiters = new Map()
  let seq = 1
  let closed = false

  const failAll = err => {
    for (const [, w] of waiters) {
      clearTimeout(w.timer)
      w.reject(err)
    }
    waiters.clear()
  }

  const onAbort = () => {
    closed = true
    failAll(new Error("Aborted"))
    void killProcessTree(child.pid)
  }
  signal?.addEventListener?.("abort", onAbort, { once: true })

  child.stdout?.setEncoding("utf8")
  child.stdout?.on("data", chunk => {
    buf += chunk
    let nl
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (msg && typeof msg === "object" && Object.hasOwn(msg, "id") && waiters.has(msg.id)) {
        const w = waiters.get(msg.id)
        waiters.delete(msg.id)
        clearTimeout(w.timer)
        if (msg.error) w.reject(new Error(formatRpcError(msg.error)))
        else w.resolve(msg.result)
      }
    }
  })

  let stderrText = ""
  child.stderr?.on("data", chunk => { stderrText = (stderrText + chunk.toString("utf8")).slice(-16384) })
  child.on("close", () => {
    closed = true
    failAll(new Error(stderrText.trim() || "opencode acp exited unexpectedly"))
  })
  child.on("error", err => {
    closed = true
    failAll(err)
  })

  const rpc = (method, params) => {
    if (closed) return Promise.reject(new Error("opencode acp closed"))
    const id = seq++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(id)
        reject(new Error(`opencode acp ${method} timed out`))
      }, timeoutMs)
      timer.unref?.()
      waiters.set(id, { resolve, reject, timer })
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
      } catch (err) {
        waiters.delete(id)
        clearTimeout(timer)
        reject(err)
      }
    })
  }

  try {
    await rpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: BRIDGE_INFO,
    })
    const created = await rpc("session/new", { cwd: workDir, mcpServers: [] })
    const sessionId = created.sessionId
    const account = currentAccount()
    const entry = { sessionId, profileId: account?.profileId, accountDir: account?.dir }
    await recordMadeSession(entry).catch(() => {})
    const configOptions = created.configOptions || []
    const modelOpt = configOptions.find(o => o.id === "model")
    const rawOptions = Array.isArray(modelOpt?.options) ? modelOpt.options : []
    const googleModels = rawOptions.filter(o => typeof o.value === "string" && o.value.startsWith(GOOGLE_PLAN_PREFIX))

    const currentModelId = modelOpt?.currentValue || ""
    const models = []
    for (const opt of googleModels) {
      const acpId = opt.value
      const shortId = acpId.slice(GOOGLE_PLAN_PREFIX.length)
      let efforts = []
      let defaultEffort = "default"
      try {
        const nextConfigOptions = acpId === currentModelId
          ? configOptions
          : ((await rpc("session/set_config_option", {
              sessionId,
              configId: "model",
              value: acpId,
            }))?.configOptions || [])
        const effortOpt = nextConfigOptions.find(o => o.id === "effort" || o.category === "thought_level")
        if (effortOpt && Array.isArray(effortOpt.options)) {
          efforts = effortOpt.options
            .map(e => String(e.value || "").toLowerCase())
            .filter(v => v && v !== "default")
          if (effortOpt.currentValue && effortOpt.currentValue !== "default") {
            defaultEffort = String(effortOpt.currentValue).toLowerCase()
          } else if (efforts.includes("high")) {
            defaultEffort = "high"
          } else if (efforts.length) {
            defaultEffort = efforts[efforts.length - 1]
          }
        }
      } catch {}
      models.push({
        id: shortId,
        acpId,
        name: cleanModelName(opt.name, shortId),
        efforts,
        defaultEffort,
      })
    }

    await rpc("session/delete", { sessionId }).then(() => forgetMadeSession(entry)).catch(() => {})
    return models
  } finally {
    signal?.removeEventListener?.("abort", onAbort)
    try { child.stdin.end() } catch {}
    await killProcessTree(child.pid)
    await removeDirSafe(workDir)
  }
}

export function catalogCachePath(profileDir = currentAccount()?.dir) {
  if (profileDir) {
    return path.join(profileDir, "catalog.json")
  }
  if (process.env.OPENCODE_ACP_CATALOG_CACHE) {
    return process.env.OPENCODE_ACP_CATALOG_CACHE
  }
  const base = process.platform === "win32"
    ? (process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"))
    : (process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"))
  return path.join(base, "magpie", "google-ai-plan-catalog.json")
}

export const CATALOG_CACHE_TTL_MS = 24 * 60 * 60 * 1000

export function readCachedCatalog(profileDir = currentAccount()?.dir) {
  try {
    const raw = fs.readFileSync(catalogCachePath(profileDir), "utf8")
    const parsed = JSON.parse(raw)
    if (
      parsed?.version === 1 && !parsed.isFallback &&
      typeof parsed.fetchedAt === "number" &&
      Date.now() - parsed.fetchedAt <= CATALOG_CACHE_TTL_MS &&
      Array.isArray(parsed?.models) &&
      parsed.models.length > 0
    ) {
      return parsed
    }
  } catch {}
  return null
}

export function writeCachedCatalog(models, email = "", profileDir = currentAccount()?.dir) {
  try {
    const file = catalogCachePath(profileDir)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      fetchedAt: Date.now(),
      email,
      models,
    }, null, 2), { mode: 0o600 })
  } catch {}
}

export async function deleteSessionCli(cliPath, sessionId, { standalone = true, env, signal } = {}) {
  if (!cliPath || typeof sessionId !== "string" || !sessionId || sessionId.startsWith("-")) return false
  const result = await runOpencodeCapture(cliPath, ["session", "delete", sessionId, ...(standalone ? ["--standalone"] : [])], {
    env, accountEnv: false, signal,
  })
  if (result.error) return false
  if (result.code === 0) return true
  const msg = stripAnsi(`${result.stderr || ""}\n${result.stdout || ""}`)
  return /session not found/i.test(msg)
}

export async function deleteOrphanSession(cliPath, entry, signal) {
  if (entry.accountDir && !fs.existsSync(entry.accountDir)) return true
  const env = entry.accountDir ? accountEnv(entry.accountDir, process.env) : process.env
  return deleteSessionCli(cliPath, entry.sessionId, { env, signal })
}

export function listCachedAccountCatalogs() {
  const catalogs = new Map()
  const main = readCachedCatalog(null)
  if (main) catalogs.set("default", main)
  const root = accountsDir()
  let profiles
  try { profiles = fs.readdirSync(root, { withFileTypes: true }) } catch { return catalogs }
  for (const profile of profiles) {
    if (!profile.isDirectory() || !isValidProfileId(profile.name) || isKeptProfileId(profile.name)) continue
    const catalog = readCachedCatalog(path.join(root, profile.name))
    if (catalog) catalogs.set("profile:" + profile.name, catalog)
  }
  return catalogs
}
