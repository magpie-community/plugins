import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { windowsRuntime, windowsWorkerEnv } from "./windows-client.mjs"
import winSdk from "./shim/sdk.cjs"

const WORKER_PATH = fileURLToPath(new URL("./turing-worker.cjs", import.meta.url))
const REFRESH_INTERVAL_MS = 4 * 60 * 1000 // refresh at 4m (before ~5m upstream expiry)
const TOKEN_MAX_AGE_MS = 5 * 60 * 1000    // never send a stale token older than 5m
const FAIL_BACKOFF_MS = 60 * 1000
const STRUCTURAL_BACKOFF_MS = 10 * 60 * 1000
const NATIVE_TIMEOUT_MS = 15_000
const WINE_TIMEOUT_MS = 25_000
const MAX_TOKEN_FILE_BYTES = 8192

const DEFAULT_SHIM_DIRS = [
  join(homedir(), ".local", "share", "magpie-workbuddy-turing-shim"),
  join(homedir(), ".dsh", "turing-sdk-macos-shim"),
]
const DEFAULT_APP_SDK_DIR = join(
  process.env.WORKBUDDY_APP_PATH || "/Applications/WorkBuddy.app",
  "Contents",
  "Resources",
  "app.asar.unpacked",
  "native",
  "turing-sdk",
)

let cache = null // { token: string, fetchedAt: number, ms: number }
let lastError = null
let nextRetryAt = 0
let inFlight = null

function disabled() {
  const v = (process.env.MAGPIE_WORKBUDDY_DEVICE_TOKEN || "").trim().toLowerCase()
  return v === "0" || v === "false" || v === "off" || v === "no"
}

function resolveNodeBin() {
  if (process.platform === "win32") {
    const bins = [
      process.env.WORKBUDDY_NODE_BIN,
      !process.versions.electron && !process.versions.bun && process.execPath,
      join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"),
      join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Programs", "nodejs", "node.exe"),
    ]
    return bins.find(bin => bin && (bin === "node.exe" || bin === "node" || existsSync(bin))) || "node.exe"
  }
  for (const cand of [
    process.env.WORKBUDDY_NODE_BIN,
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
    "node",
  ]) {
    if (!cand) continue
    if (cand === "node" || existsSync(cand)) return cand
  }
  return "node"
}

function toWinePath(posixPath) {
  return "Z:" + String(posixPath).replace(/\//g, "\\")
}

function toWslWinPath(posixPath) {
  const m = /^\/mnt\/([a-zA-Z])\/(.*)$/.exec(String(posixPath))
  if (!m) return ""
  return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, "\\")}`
}

function readTokenFile(filePath) {
  const p = String(filePath || "").trim()
  if (!p || !existsSync(p)) return { token: "", error: "token-file-missing" }
  try {
    const st = statSync(p)
    if (!st.isFile() || st.size <= 0 || st.size > MAX_TOKEN_FILE_BYTES) {
      return { token: "", error: "token-file-invalid-size" }
    }
    const raw = readFileSync(p, "utf8").trim()
    if (!raw) return { token: "", error: "token-file-empty" }
    let tok = raw
    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw)
      tok = typeof parsed?.token === "string" ? parsed.token.trim() : ""
    }
    if (!tok.startsWith("v3:") || tok.length < 100) {
      return { token: "", error: "token-file-malformed" }
    }
    return { token: tok, error: null }
  } catch {
    return { token: "", error: "token-file-unreadable" }
  }
}

function resolveShimCandidates() {
  const custom = (process.env.WORKBUDDY_TURING_SHIM_DIR || "").trim()
  return custom ? [custom, ...DEFAULT_SHIM_DIRS] : DEFAULT_SHIM_DIRS
}

function loadLinuxRunner() {
  for (const dir of resolveShimCandidates()) {
    const manifestPath = join(dir, "runner.json")
    if (!existsSync(manifestPath)) continue
    try {
      const cfg = JSON.parse(readFileSync(manifestPath, "utf8"))
      if (cfg?.mode === "wine" && cfg.wineBin && cfg.nodeExe && cfg.sdkDirLinux) {
        if (
          existsSync(cfg.wineBin) &&
          existsSync(cfg.nodeExe) &&
          existsSync(join(cfg.sdkDirLinux, "build", "Release", "turing_sdk.node"))
        ) {
          return {
            mode: "wine",
            shimDir: dir,
            wineBin: cfg.wineBin,
            winePrefix: cfg.winePrefix || join(dir, ".wineprefix"),
            nodeExe: cfg.nodeExe,
            sdkDir: cfg.sdkDirLinux,
            sdkDirWin: cfg.sdkDirWin || toWinePath(cfg.sdkDirLinux),
          }
        }
      }
      if (cfg?.mode === "wsl" && cfg.nodeExe && cfg.sdkDirLinux) {
        if (
          existsSync(cfg.nodeExe) &&
          existsSync(join(cfg.sdkDirLinux, "build", "Release", "turing_sdk.node"))
        ) {
          return {
            mode: "wsl",
            shimDir: dir,
            nodeExe: cfg.nodeExe,
            sdkDir: cfg.sdkDirLinux,
            sdkDirWin: cfg.sdkDirWin || toWslWinPath(cfg.sdkDirLinux),
          }
        }
      }
    } catch {}
  }
  return null
}

function resolveRuntime() {
  const tokenFile = (process.env.WORKBUDDY_DEVICE_TOKEN_FILE || "").trim()
  if (tokenFile) {
    return { mode: "file", sdkDir: tokenFile }
  }
  if (process.platform === "win32") return windowsRuntime(DEFAULT_SHIM_DIRS)
  const envDir = (process.env.WORKBUDDY_TURING_SDK_DIR || "").trim()
  if (envDir) {
    return existsSync(join(envDir, "build", "Release", "turing_sdk.node"))
      ? { mode: "native", sdkDir: envDir }
      : null
  }
  if (process.platform === "linux") {
    const runner = loadLinuxRunner()
    if (runner) return runner
  }
  for (const dir of resolveShimCandidates()) {
    if (existsSync(join(dir, "index.cjs")) && existsSync(join(dir, "build", "Release", "turing_sdk.node"))) {
      return { mode: "native", sdkDir: dir }
    }
  }
  if (process.platform !== "darwin" && existsSync(join(DEFAULT_APP_SDK_DIR, "build", "Release", "turing_sdk.node"))) {
    return { mode: "native", sdkDir: DEFAULT_APP_SDK_DIR }
  }
  return null
}

function resolveSdkDir() {
  const rt = resolveRuntime()
  return rt ? rt.sdkDir : ""
}

function isDomesticSdk(sdkDir) {
  const variantPath = join(sdkDir, "build", "Release", "turing-sdk-variant.json")
  if (!existsSync(variantPath)) return true
  try {
    const parsed = JSON.parse(readFileSync(variantPath, "utf8"))
    return parsed?.variant === "domestic"
  } catch {
    return false
  }
}

function parseWorkerClose({ code, signal, stdout = "", stderr = "", outFileContent = null }) {
  const fromOutFile = typeof outFileContent === "string"
  const rawOut = fromOutFile ? outFileContent : stdout
  const lastLine = rawOut.trim().split("\n").at(-1) || ""
  try {
    const msg = JSON.parse(lastLine)
    const tok = typeof msg?.token === "string" ? msg.token.trim() : ""
    const validOutFileToken = fromOutFile && tok.startsWith("v3:") && tok.length >= 100
    if ((code === 0 || validOutFileToken) && msg?.ok && tok) {
      return { ok: true, token: tok, ms: msg.ms ?? 0, error: null }
    }
    return { ok: false, token: "", ms: 0, error: `${msg?.reason || "exit-" + code}` }
  } catch {
    const errTail = String(stderr || "").trim().replace(/\s+/g, " ").slice(0, 160)
    return {
      ok: false,
      token: "",
      ms: 0,
      error: `bad-json-exit-${code}${signal ? "-sig-" + signal : ""}${errTail ? ":" + errTail : ""}`,
    }
  }
}

function spawnWorkerOnce(rt) {
  const timeoutMs = rt.mode === "wine" ? WINE_TIMEOUT_MS : NATIVE_TIMEOUT_MS
  let cmd = ""
  let args = []
  let outTempDir = ""
  let outFileLinux = ""
  const baseEnv = {
    ...(rt.nativeFile ? windowsWorkerEnv(rt) : process.env),
    PATH: process.env.PATH || "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME || homedir(),
    TURING_TIMEOUT_MS: String(timeoutMs),
    TURING_CHANNEL_ID: process.env.WORKBUDDY_TURING_CHANNEL_ID || "109144",
    TURING_PRODUCT_NAME: "WorkBuddy",
    TURING_PRODUCT_VERSION: process.env.WORKBUDDY_APP_VERSION || "5.13.2",
    TURING_KEYCHAIN_STORAGE: "0",
  }

  if (rt.mode === "wine") {
    delete baseEnv.LD_PRELOAD
    outTempDir = mkdtempSync(join(tmpdir(), "wb-turing-"))
    outFileLinux = join(outTempDir, "out.json")
    cmd = rt.wineBin
    args = [rt.nodeExe, toWinePath(WORKER_PATH), "token"]
    Object.assign(baseEnv, {
      WINEPREFIX: rt.winePrefix,
      WINEDEBUG: "-all",
      TURING_SDK_DIR: rt.sdkDirWin,
      TURING_OUT_FILE: toWinePath(outFileLinux),
    })
  } else if (rt.mode === "wsl") {
    const workerWin = toWslWinPath(WORKER_PATH)
    if (!rt.sdkDirWin || !workerWin) {
      return Promise.resolve({ tok: "", err: "wsl-unmapped-path", structural: true })
    }
    cmd = rt.nodeExe
    args = [workerWin, "token"]
    Object.assign(baseEnv, {
      TURING_SDK_DIR: rt.sdkDirWin,
      WSLENV: "TURING_SDK_DIR:TURING_TIMEOUT_MS:TURING_CHANNEL_ID:TURING_PRODUCT_NAME:TURING_PRODUCT_VERSION:TURING_KEYCHAIN_STORAGE",
    })
  } else {
    baseEnv.TMPDIR = process.env.TMPDIR || tmpdir()
    cmd = resolveNodeBin()
    args = [WORKER_PATH, "token"]
    baseEnv.TURING_SDK_DIR = rt.sdkDir
  }

  return new Promise((resolve) => {
    let settled = false
    let stdout = ""
    let stderr = ""
    let outPoll = null
    let killTimer
    const cleanupOutFile = () => {
      if (outPoll) {
        clearInterval(outPoll)
        outPoll = null
      }
      if (outTempDir) {
        try { rmSync(outTempDir, { recursive: true, force: true }) } catch {}
      }
    }
    const done = (res) => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      cleanupOutFile()
      resolve(res)
    }
    let child
    try {
      child = spawn(cmd, args, {
        stdio: ["ignore", outFileLinux ? "ignore" : "pipe", "pipe"],
        windowsHide: true,
        env: baseEnv,
      })
    } catch (e) {
      return done({ tok: "", err: `spawn-failed:${e?.code || e?.message || e}`, structural: true })
    }
    killTimer = setTimeout(() => {
      try { child.kill("SIGKILL") } catch {}
      done({ tok: "", err: "parent-timeout", structural: false })
    }, timeoutMs + 4000)
    if (typeof killTimer.unref === "function") killTimer.unref()

    // On Linux Wine, TuringShieldSDK.dll writes outFile atomically via renameSync
    // in ~1-2s, while background WMI/WinHTTP threads can stall CRT exit() for 60s
    // or abort during C++ static teardown. Harvest outFile as soon as it lands.
    if (outFileLinux) {
      outPoll = setInterval(() => {
        if (settled || !existsSync(outFileLinux)) return
        let outFileContent = null
        try { outFileContent = readFileSync(outFileLinux, "utf8") } catch {}
        if (!outFileContent) return
        const parsed = parseWorkerClose({ code: 0, signal: null, stdout: "", stderr, outFileContent })
        try { child.kill("SIGKILL") } catch {}
        if (parsed.ok) {
          done({ tok: parsed.token, ms: parsed.ms, err: null, structural: false })
        } else {
          done({ tok: "", err: parsed.error, structural: false })
        }
      }, 80)
      if (typeof outPoll.unref === "function") outPoll.unref()
    }

    if (child.stdout) {
      child.stdout.on("data", (chunk) => {
        if (stdout.length < 32768) stdout += String(chunk)
      })
    }
    if (child.stderr) {
      child.stderr.on("data", (chunk) => {
        if (stderr.length < 2048) stderr += String(chunk)
      })
    }
    child.on("error", (e) => {
      done({ tok: "", err: `child-error:${e?.code || e?.message || e}`, structural: true })
    })
    child.on("close", (code, signal) => {
      if (settled) return
      let outFileContent = null
      if (outFileLinux && existsSync(outFileLinux)) {
        try { outFileContent = readFileSync(outFileLinux, "utf8") } catch {}
      }
      const parsed = parseWorkerClose({ code, signal, stdout, stderr, outFileContent })
      if (parsed.ok) {
        return done({ tok: parsed.token, ms: parsed.ms, err: null, structural: false })
      }
      done({ tok: "", err: parsed.error, structural: code === 1 })
    })
  })
}

async function spawnWorker() {
  const rt = resolveRuntime()
  if (!rt) {
    lastError = "sdk-missing"
    nextRetryAt = Date.now() + STRUCTURAL_BACKOFF_MS
    return ""
  }
  if (rt.mode === "file") {
    const res = readTokenFile(rt.sdkDir)
    if (res.token) {
      cache = { token: res.token, fetchedAt: Date.now(), ms: 0 }
      lastError = null
      nextRetryAt = 0
      return res.token
    }
    lastError = res.error || "token-file-failed"
    nextRetryAt = Date.now() + FAIL_BACKOFF_MS
    return ""
  }
  const domestic = rt.nativeFile ? winSdk.isDomesticSdk(rt.sdkDir, rt.nativeFile) : isDomesticSdk(rt.sdkDir)
  if (!domestic) {
    lastError = "sdk-non-domestic"
    nextRetryAt = Date.now() + STRUCTURAL_BACKOFF_MS
    return ""
  }

  const maxAttempts = rt.mode === "wine" ? 3 : 1
  let lastRes = { tok: "", err: "unknown", structural: false }
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    lastRes = await spawnWorkerOnce(rt)
    if (lastRes.tok) {
      cache = { token: lastRes.tok, fetchedAt: Date.now(), ms: lastRes.ms ?? 0 }
      lastError = null
      nextRetryAt = 0
      return lastRes.tok
    }
    if (lastRes.structural || attempt === maxAttempts) break
    await new Promise((r) => setTimeout(r, 300))
  }
  lastError = lastRes.err
  nextRetryAt = Date.now() + (lastRes.structural ? STRUCTURAL_BACKOFF_MS : FAIL_BACKOFF_MS)
  return ""
}

export async function getTuringToken() {
  if (disabled()) return ""
  const now = Date.now()
  if (cache && now - cache.fetchedAt < REFRESH_INTERVAL_MS) return cache.token
  if (now < nextRetryAt) {
    return cache && now - cache.fetchedAt < TOKEN_MAX_AGE_MS ? cache.token : ""
  }
  if (!inFlight) {
    inFlight = spawnWorker().finally(() => { inFlight = null })
  }
  const fresh = await inFlight
  if (fresh) return fresh
  return cache && Date.now() - cache.fetchedAt < TOKEN_MAX_AGE_MS ? cache.token : ""
}

// Attaches X-Device-Token for CN WorkBuddy ONLY; never touches workbuddy-ai or API-key sessions.
export async function attachTuringToken(site, headers, account) {
  if (!site || site.ai || account?.source === "key") return false
  const tok = await getTuringToken()
  if (!tok) return false
  if (headers instanceof Headers) {
    headers.set("X-Device-Token", tok)
    headers.delete("X-Machine-ID")
    headers.delete("X-Session-ID")
  } else if (headers && typeof headers === "object") {
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === "x-machine-id" || k.toLowerCase() === "x-session-id" || k.toLowerCase() === "x-device-token") {
        delete headers[k]
      }
    }
    headers["X-Device-Token"] = tok
  }
  return true
}

export function getTuringStatus() {
  const rt = resolveRuntime()
  return {
    disabled: disabled(),
    mode: rt ? rt.mode : null,
    sdkDir: rt ? rt.sdkDir : null,
    cached: !!cache,
    length: cache ? cache.token.length : 0,
    ageMs: cache ? Date.now() - cache.fetchedAt : null,
    lastMs: cache ? cache.ms : null,
    lastError,
  }
}

export const _test = {
  disabled,
  isDomesticSdk,
  resolveSdkDir,
  resolveRuntime,
  resolveNodeBin,
  readTokenFile,
  parseWorkerClose,
  toWinePath,
  toWslWinPath,
  resetCache() {
    cache = null
    lastError = null
    nextRetryAt = 0
    inFlight = null
  },
}
