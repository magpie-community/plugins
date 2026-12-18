import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ensureMountUnderLimit } from "./cache-guard.mjs"
import { checkViaDaemon } from "./daemon-client.mjs"
import { callHelperJson, ensureResidentDaemonBestEffort } from "./helper-rpc.mjs"
import { runNativeAutoHeal } from "./pool-heal.mjs"
import { connectFolderNative, getPoolStatusNative, preparePoolSlotsNative, runGeminiTaskNative } from "./runner.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const PKG_ROOT = path.resolve(__dirname, "..")
export const CORE_DIR = path.join(PKG_ROOT, "core")
export const TEMPLATES_BRAIN_DIR = path.join(PKG_ROOT, "templates", "ga-brain")
export const IS_WIN = process.platform === "win32"
export const IS_MAC = process.platform === "darwin"

const PROFILE_FILES = {
  image: ["TASTE-IMAGE.md", "PROTOCOL.md"],
  media: ["TASTE-MEDIA.md", "PROTOCOL.md"],
  search: ["TASTE-SEARCH.md", "PROTOCOL.md"],
  youtube: ["TASTE-YOUTUBE.md", "PROTOCOL.md"],
  ui: ["TASTE-UI.md", "PROTOCOL.md"],
  research: ["PROTOCOL.md"],
  audit: ["PROTOCOL.md"],
  code: ["PROTOCOL.md"],
}

export function getStateDir() {
  const envDir = (process.env.GEMINI_APP_RUN_STATE_DIR || "").trim()
  if (envDir) return envDir
  if (IS_WIN) {
    const base = process.env.LOCALAPPDATA || os.tmpdir()
    return path.join(base, "antigravity-turbo", "state")
  }
  return "/tmp/gemini-app-run-state"
}

export function getBinDir() {
  if (IS_WIN) {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
    return path.join(base, "magpie-gemini-desktop", "bin")
  }
  return path.join(os.homedir(), ".local", "share", "magpie-gemini-desktop", "bin")
}

export function getHelperSourcePath() {
  return path.join(CORE_DIR, IS_WIN ? "uia_helper.cs" : "ax_helper.swift")
}

function sha256File(p) {
  try {
    return crypto.createHash("sha256").update(readFileSync(p)).digest("hex")
  } catch {
    return ""
  }
}

/**
 * Resolve writable helper binary path.
 * Reuses an already-authorized Antigravity Turbo helper when present and matching source
 * so macOS users do not have to re-approve Accessibility TCC twice.
 */
export function resolveHelperBinPath() {
  const explicit = (process.env.GEMINI_APP_RUN_HELPER_BIN || "").trim()
  if (explicit) return explicit

  const binName = IS_WIN ? "gemini-uia-helper.exe" : "gemini-ax-helper"
  const srcName = IS_WIN ? "uia_helper.cs" : "ax_helper.swift"
  const srcPath = getHelperSourcePath()
  const srcMtime = existsSync(srcPath) ? statSync(srcPath).mtimeMs : 0
  const srcHash = existsSync(srcPath) ? sha256File(srcPath) : ""

  const localBase = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
  const turboDirs = IS_WIN
    ? [path.join(localBase, "antigravity-turbo", "core")]
    : [path.join(os.homedir(), ".local", "share", "antigravity-turbo", "core")]

  for (const dir of turboDirs) {
    const cand = path.join(dir, binName)
    if (cand && existsSync(cand)) {
      try {
        const siblingSrc = path.join(dir, srcName)
        const sameSource = srcHash && existsSync(siblingSrc) && sha256File(siblingSrc) === srcHash
        if (sameSource || statSync(cand).mtimeMs >= srcMtime) return cand
      } catch {}
    }
  }

  return path.join(getBinDir(), binName)
}

export function buildSubprocessEnv(extra = {}) {
  const helperBin = resolveHelperBinPath()
  const env = {
    ...process.env,
    GEMINI_APP_RUN_STATE_DIR: getStateDir(),
    GEMINI_APP_RUN_HELPER_BIN: helperBin,
    ...extra,
  }
  if (!IS_WIN) {
    const basePath = env.PATH || ""
    const prefix = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    if (!basePath.includes("/opt/homebrew/bin")) {
      env.PATH = `${prefix}:${basePath}`
    }
  }
  return env
}

function findWindowsCsc() {
  const windir = process.env.WINDIR || "C:\\Windows"
  const dirs = [
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319"),
  ]
  for (const fw of dirs) {
    const csc = path.join(fw, "csc.exe")
    const wpf = path.join(fw, "WPF")
    if (existsSync(csc) && existsSync(path.join(wpf, "UIAutomationClient.dll"))) {
      return { csc, wpf }
    }
  }
  return null
}

export function ensureHelperBinary({ compile = true } = {}) {
  const helperBin = resolveHelperBinPath()
  const srcPath = getHelperSourcePath()
  if (!IS_MAC && !IS_WIN) {
    return {
      ok: false,
      platform: process.platform,
      helperBin,
      error: "Google Gemini Desktop App automation requires macOS (AXUIElement) or Windows 10/11 (UIAutomation).",
    }
  }

  const explicitHelper = (process.env.GEMINI_APP_RUN_HELPER_BIN || "").trim()
  if (explicitHelper && existsSync(explicitHelper)) {
    return { ok: true, compiled: false, helperBin: explicitHelper }
  }

  let needBuild = !existsSync(helperBin)
  if (!needBuild && existsSync(srcPath)) {
    try {
      const siblingSrc = path.join(path.dirname(helperBin), path.basename(srcPath))
      const sameSource = existsSync(siblingSrc) && sha256File(siblingSrc) === sha256File(srcPath)
      if (!sameSource && statSync(srcPath).mtimeMs > statSync(helperBin).mtimeMs) needBuild = true
    } catch {
      needBuild = true
    }
  }
  if (!needBuild) {
    return { ok: true, compiled: false, helperBin }
  }
  if (!compile) {
    return { ok: false, compiled: false, helperBin, needsCompile: true }
  }
  if (!existsSync(srcPath)) {
    return { ok: false, compiled: false, helperBin, error: `Helper source missing: ${srcPath}` }
  }

  mkdirSync(path.dirname(helperBin), { recursive: true })
  const tmpBin = `${helperBin}.tmp.${process.pid}.${crypto.randomBytes(2).toString("hex")}${IS_WIN ? ".exe" : ""}`

  const cleanupTmp = () => {
    try {
      if (existsSync(tmpBin)) unlinkSync(tmpBin)
    } catch {}
  }

  if (IS_WIN) {
    const net = findWindowsCsc()
    if (!net) {
      return {
        ok: false,
        compiled: false,
        helperBin,
        error: "Built-in .NET Framework v4.0.30319 csc.exe or WPF UIAutomationClient.dll not found.",
      }
    }
    const r = spawnSync(
      net.csc,
      [
        "/nologo",
        "/utf8output",
        "/optimize+",
        "/platform:anycpu",
        "/target:exe",
        `/out:${tmpBin}`,
        `/r:${path.join(net.wpf, "UIAutomationClient.dll")}`,
        `/r:${path.join(net.wpf, "UIAutomationTypes.dll")}`,
        `/r:${path.join(net.wpf, "WindowsBase.dll")}`,
        "/r:System.Windows.Forms.dll",
        "/r:System.Drawing.dll",
        "/r:System.Web.Extensions.dll",
        srcPath,
      ],
      { encoding: "utf8", timeout: 60000, windowsHide: true }
    )
    if (r.status !== 0) {
      cleanupTmp()
      return { ok: false, compiled: false, helperBin, error: (r.stderr || r.stdout || "csc.exe failed").trim() }
    }
    try {
      renameWithRetrySync(tmpBin, helperBin)
      return { ok: true, compiled: true, helperBin }
    } catch (err) {
      cleanupTmp()
      return { ok: false, compiled: false, helperBin, error: `Failed to install compiled helper: ${err?.message || err}` }
    }
  }

  // macOS swiftc -Onone (~4.5s compile vs ~30s for -O; daemon stays ~1ms)
  // Try clean toolchain candidates (Xcode / Homebrew Swift / swiftly / /usr/bin/swiftc)
  // so GUI-launched minimal PATH or upgraded-CLT SwiftBridging collisions self-heal.
  const buildEnv = { ...process.env }
  delete buildEnv.SDKROOT
  delete buildEnv.CPATH
  delete buildEnv.C_INCLUDE_PATH
  delete buildEnv.CPLUS_INCLUDE_PATH

  const rawCandidates = [
    path.join(os.homedir(), ".swiftly", "bin", "swiftc"),
    "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
    "/opt/homebrew/opt/swift/bin/swiftc",
    "/usr/local/opt/swift/bin/swiftc",
    "swiftc",
    "/usr/bin/swiftc",
  ]
  const swiftcCandidates = []
  for (const c of rawCandidates) {
    if (!swiftcCandidates.includes(c) && (c === "swiftc" || existsSync(c))) {
      swiftcCandidates.push(c)
    }
  }

  let r = { status: 1, stderr: "", stdout: "" }
  for (const swiftcBin of swiftcCandidates) {
    cleanupTmp()
    r = spawnSync(swiftcBin, ["-Onone", srcPath, "-o", tmpBin], { encoding: "utf8", timeout: 120000, env: buildEnv })
    if (r.status === 0) break
  }
  if (r.status !== 0) {
    cleanupTmp()
    const rawErr = (r.stderr || r.stdout || "").trim()
    const isCltBridgeCollision = /SwiftBridging|module\.modulemap/i.test(rawErr)
    return {
      ok: false,
      compiled: false,
      helperBin,
      error: isCltBridgeCollision
        ? "Apple Command Line Tools SwiftBridging modulemap conflict (stale /Library/Developer/CommandLineTools/usr/include/swift/module.modulemap). Run `sudo rm -rf /Library/Developer/CommandLineTools && xcode-select --install` (or install Xcode / Homebrew swift)."
        : rawErr || "swiftc failed (install Xcode Command Line Tools via xcode-select --install)",
    }
  }
  try {
    renameWithRetrySync(tmpBin, helperBin)
    return { ok: true, compiled: true, helperBin }
  } catch (err) {
    cleanupTmp()
    return { ok: false, compiled: false, helperBin, error: `Failed to install compiled helper: ${err?.message || err}` }
  }
}

export function findGaBrainDir(startDir) {
  if (startDir) {
    let cur = path.resolve(startDir)
    for (let i = 0; i < 6; i++) {
      const cand = path.join(cur, ".ga-brain")
      if (existsSync(cand)) return cand
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }
  if (existsSync(TEMPLATES_BRAIN_DIR)) return TEMPLATES_BRAIN_DIR
  return null
}

export function buildProfiledBrief(briefText, { profile = "", dir = "", heavy = false } = {}) {
  const parts = []
  if (heavy) parts.push("[重]")

  const pKey = String(profile || "").trim().toLowerCase()
  if (pKey && PROFILE_FILES[pKey]) {
    const brainDir = findGaBrainDir(dir)
    if (brainDir) {
      const files = PROFILE_FILES[pKey]
        .map((f) => path.join(brainDir, f))
        .filter((f) => existsSync(f))
      if (files.length) {
        parts.push(
          `[共享外脑指针 profile=${pKey}] 开始前请先读取以下规范文件并严格遵守（成品直接落盘，result.md 仅回 ≤12 行路径清单）：\n` +
            files.map((f) => `- ${f}`).join("\n")
        )
      }
    }
  }
  parts.push(String(briefText || "").trim())
  return parts.filter(Boolean).join("\n\n")
}

export function parseTrailingJson(text) {
  const s = String(text || "").trim()
  if (!s) return null
  try {
    return JSON.parse(s)
  } catch {}
  const lastClose = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"))
  if (lastClose < 0) return null
  const openChar = s[lastClose] === "}" ? "{" : "["
  const sliceEnd = lastClose + 1

  const lineStartCandidates = []
  for (let i = 0; i < lastClose; i++) {
    if (s[i] === openChar && (i === 0 || s[i - 1] === "\n" || s[i - 1] === "\r")) {
      lineStartCandidates.push(i)
    }
  }
  for (const idx of lineStartCandidates) {
    try {
      return JSON.parse(s.slice(idx, sliceEnd))
    } catch {}
  }

  const seen = new Set(lineStartCandidates)
  let tried = 0
  let pos = s.indexOf(openChar)
  while (pos >= 0 && pos < lastClose && tried < 128) {
    if (!seen.has(pos)) {
      tried++
      try {
        return JSON.parse(s.slice(pos, sliceEnd))
      } catch {}
    }
    pos = s.indexOf(openChar, pos + 1)
  }
  return null
}

export async function runCacheCleaner({ dir = "", dryRun = false, force = false } = {}) {
  return ensureMountUnderLimit(dir || "", {
    activeDir: dir || "",
    dryRun: Boolean(dryRun),
    forceScan: Boolean(force),
    stateDir: getStateDir(),
  })
}

export async function runAutoHeal({ dir = "", forceCache = false, unpause = false, reason = "magpie" } = {}) {
  const helper = ensureHelperBinary({ compile: false })
  const stateDir = getStateDir()
  return runNativeAutoHeal({
    dir,
    reason,
    forceCache: Boolean(forceCache),
    unpause: Boolean(unpause),
    stateDir,
    helperBin: helper.ok ? helper.helperBin : "",
    prepareSlotFn: helper.ok
      ? (mountDir) => preparePoolSlotsNative({ dir: mountDir, count: 1, stateDir, helperBin: helper.helperBin })
      : null,
  })
}

export async function connectFolder({ dir = "" } = {}) {
  const helper = ensureHelperBinary({ compile: true })
  if (!helper.ok) {
    return { ok: false, code: 15, error: helper.error || "Native helper binary not ready" }
  }
  return connectFolderNative({ dir, stateDir: getStateDir(), helperBin: helper.helperBin })
}

export async function getPoolStatus() {
  const helper = ensureHelperBinary({ compile: false })
  const pool = await getPoolStatusNative({ stateDir: getStateDir() })
  return {
    platform: process.platform,
    runtime: "native-node-zero-python",
    state_dir: getStateDir(),
    helper_bin: helper.helperBin,
    helper_ready: helper.ok,
    pool,
  }
}

function sleepSync(ms) {
  try {
    const sab = new SharedArrayBuffer(4)
    Atomics.wait(new Int32Array(sab), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) {}
  }
}

function renameWithRetrySync(src, dest, retries = 8) {
  let lastErr = null
  for (let i = 0; i <= retries; i++) {
    try {
      renameSync(src, dest)
      return
    } catch (err) {
      lastErr = err
      const code = err?.code || ""
      if (i < retries && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        sleepSync(20 + i * 25)
        continue
      }
      throw err
    }
  }
  if (lastErr) throw lastErr
}

function atomicWriteFileSync(targetPath, content) {
  mkdirSync(path.dirname(targetPath), { recursive: true })
  const tmp = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(3).toString("hex")}`
  try {
    writeFileSync(tmp, content, "utf8")
    renameWithRetrySync(tmp, targetPath)
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {}
    throw err
  }
}

function withFileLockSync(lockPath, fn, { timeoutMs = 4000, staleMs = 15000 } = {}) {
  mkdirSync(path.dirname(lockPath), { recursive: true })
  const deadline = Date.now() + timeoutMs
  let fd = null
  while (true) {
    try {
      fd = openSync(lockPath, "wx")
      writeFileSync(fd, `${process.pid}\n`, "utf8")
      break
    } catch (err) {
      if (err?.code !== "EEXIST") break
      try {
        const st = statSync(lockPath)
        if (Date.now() - st.mtimeMs > staleMs) {
          unlinkSync(lockPath)
          continue
        }
      } catch {}
      if (Date.now() >= deadline) break
      sleepSync(15 + Math.floor(Math.random() * 25))
    }
  }
  try {
    return fn()
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {}
      try {
        unlinkSync(lockPath)
      } catch {}
    }
  }
}

function isPidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0)
    return true
  } catch (err) {
    return err?.code === "EPERM"
  }
}

function jobsStorePath() {
  const dir = getStateDir()
  mkdirSync(dir, { recursive: true })
  return path.join(dir, "magpie_jobs.json")
}

function readJobsMap() {
  const p = jobsStorePath()
  if (!existsSync(p)) return {}
  try {
    return JSON.parse(readFileSync(p, "utf8")) || {}
  } catch {
    return {}
  }
}

export function upsertJobRecord(jobId, patch) {
  const p = jobsStorePath()
  const lockPath = `${p}.lock`
  return withFileLockSync(lockPath, () => {
    const map = readJobsMap()
    const prev = map[jobId] || {}
    const nextPatch = typeof patch === "function" ? patch(prev) : patch
    map[jobId] = { ...prev, ...nextPatch, job_id: jobId }
    // Keep latest 100 jobs bounded
    const keys = Object.keys(map)
    if (keys.length > 100) {
      keys
        .sort((a, b) => String(map[a]?.started_at || "").localeCompare(String(map[b]?.started_at || "")))
        .slice(0, keys.length - 100)
        .forEach((k) => delete map[k])
    }
    atomicWriteFileSync(p, JSON.stringify(map, null, 2))
    return map[jobId]
  })
}

function recordDispatchTelemetry(entry) {
  try {
    const stateDir = getStateDir()
    mkdirSync(stateDir, { recursive: true })
    appendFileSync(path.join(stateDir, "magpie_metrics.jsonl"), JSON.stringify(entry) + "\n", "utf8")
    const receipt = {
      ts: Date.now() / 1000,
      source: "magpie-gemini-desktop",
      label: entry.label || "",
      dir: entry.dir || "",
    }
    atomicWriteFileSync(path.join(stateDir, "last_dispatch.json"), JSON.stringify(receipt))
  } catch {}
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

export function isGeminiDesktopInstalled() {
  if (IS_MAC) {
    return existsSync("/Applications/Gemini.app") || existsSync(path.join(os.homedir(), "Applications", "Gemini.app"))
  }
  if (IS_WIN) {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
    const progFiles = process.env.ProgramFiles || "C:\\Program Files"
    return (
      existsSync(path.join(local, "Google", "Gemini")) ||
      existsSync(path.join(local, "Programs", "Gemini", "Gemini.exe")) ||
      existsSync(path.join(progFiles, "Google", "Gemini", "Gemini.exe"))
    )
  }
  return false
}

function launchGeminiDesktopBestEffort() {
  try {
    if (IS_MAC) {
      const child = spawn("open", ["-a", "Gemini"], { detached: true, stdio: "ignore" })
      child.unref()
      return true
    }
    if (IS_WIN) {
      const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
      const progFiles = process.env.ProgramFiles || "C:\\Program Files"
      const candidates = [
        path.join(local, "Google", "Gemini", "Gemini.exe"),
        path.join(local, "Programs", "Gemini", "Gemini.exe"),
        path.join(progFiles, "Google", "Gemini", "Gemini.exe"),
      ]
      const exe = candidates.find((p) => existsSync(p))
      if (exe) {
        const child = spawn(exe, [], { detached: true, stdio: "ignore" })
        child.unref()
        return true
      }
    }
  } catch {}
  return false
}

/**
 * Runtime self-heal & cold-start bootstrap probe (<3ms when already healthy).
 * Automatically compiles missing native helper, starts resident daemon, launches
 * Gemini Desktop App if closed, or triggers guided OS setup dialogs when user clicks are required.
 */
export async function ensureReadyOrBootstrap({
  dir = "",
  launchIfStopped = true,
  interactivePrompt = true,
} = {}) {
  const explicitMock = (process.env.GEMINI_APP_RUN_HELPER_BIN || "").trim()
  const helper = ensureHelperBinary({ compile: true })
  if (!helper.ok) {
    let onboarding = null
    if (interactivePrompt && !explicitMock) {
      try {
        const { runGuidedOnboarding } = await import("./onboarding.mjs")
        onboarding = await runGuidedOnboarding({ dryRun: false, force: false, triggeredBy: "runtime_probe" })
      } catch {}
    }
    return {
      ok: false,
      bootstrap_needed: true,
      reason: "helper_not_ready",
      error: helper.error || "Native helper binary not ready",
      helper_bin: helper.helperBin,
      onboarding,
      message_zh: "原生桌面驱动尚未就绪（macOS 需点安装 Apple 命令行工具），已为你拉起引导，按提示点击后重试即可。",
    }
  }

  // Test/mock helper fast pass
  if (explicitMock) {
    return { ok: true, fast_path: true, mock_helper: true, helper_bin: helper.helperBin }
  }

  const installed = isGeminiDesktopInstalled()
  if (!installed) {
    let onboarding = null
    if (interactivePrompt) {
      try {
        const { runGuidedOnboarding } = await import("./onboarding.mjs")
        onboarding = await runGuidedOnboarding({ dryRun: false, force: false, triggeredBy: "runtime_probe_no_app" })
      } catch {}
    }
    return {
      ok: false,
      bootstrap_needed: true,
      reason: "gemini_not_installed",
      error: "Official Google Gemini Desktop App is not installed (https://gemini.google.com/app/download).",
      onboarding,
      message_zh: "本机未检测到官方 Google Gemini 桌面端，已为你打开官方下载页，安装并登录后重试即可。",
    }
  }

  let check = await checkViaDaemon().catch(() => null)
  if (!check) {
    const direct = await callHelperJson("check", [], {
      helperBin: helper.helperBin,
      stateDir: getStateDir(),
      timeoutMs: 6000,
      skipDaemon: true,
    }).catch(() => null)
    check = direct?.data || null
  }

  if (IS_MAC && check?.trusted === false) {
    let onboarding = null
    if (interactivePrompt) {
      try {
        const { runGuidedOnboarding } = await import("./onboarding.mjs")
        onboarding = await runGuidedOnboarding({ dryRun: false, force: false, triggeredBy: "runtime_probe_tcc" })
      } catch {}
    }
    return {
      ok: false,
      bootstrap_needed: true,
      reason: "accessibility_not_trusted",
      error: "macOS Accessibility permission required for Gemini Desktop automation.",
      onboarding,
      message_zh: "需要一次 macOS「辅助功能」授权：已为你自动打开系统设置并高亮宿主应用，勾选后重启客户端即可。",
    }
  }

  if (launchIfStopped && check?.gemini_running === false) {
    launchGeminiDesktopBestEffort()
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      await sleep(500)
      const direct = await callHelperJson("check", [], {
        helperBin: helper.helperBin,
        stateDir: getStateDir(),
        timeoutMs: 4000,
        skipDaemon: true,
      }).catch(() => null)
      if (direct?.data?.gemini_running) {
        check = direct.data
        break
      }
    }
  }

  if (check && (IS_WIN || check.trusted === true)) {
    await ensureResidentDaemonBestEffort(helper.helperBin).catch(() => null)
  }

  if (check?.gemini_running === false) {
    return {
      ok: false,
      bootstrap_needed: true,
      reason: "gemini_not_running",
      error: "Launched Gemini Desktop App, waiting for window initialization / sign-in.",
      message_zh: "已自动帮你拉起官方 Gemini 桌面端，请确认已登录账号并进入主窗口后重试。",
    }
  }

  const connected = Array.isArray(check?.connected_folders) ? check.connected_folders : null
  if (connected && connected.length === 0) {
    let onboarding = null
    if (interactivePrompt) {
      try {
        const { runGuidedOnboarding } = await import("./onboarding.mjs")
        onboarding = await runGuidedOnboarding({ dryRun: false, force: false, triggeredBy: "runtime_probe_folder" })
      } catch {}
    }
    return {
      ok: false,
      bootstrap_needed: true,
      reason: "no_connected_folders",
      error: "Active Gemini account has no connected local folder yet.",
      onboarding,
      message_zh: "当前 Gemini 桌面端账号还未连接本地工作目录，已弹出一步指引（设置 → 已连接的文件夹 添加总目录后即可直达）。",
    }
  }

  return {
    ok: true,
    fast_path: Boolean(check?.daemon_mode),
    helper_bin: helper.helperBin,
    connected_folders: connected || [],
    target_dir: dir || "",
  }
}

export async function dispatchSync({
  dir,
  brief_text,
  profile = "",
  heavy = false,
  conv_id = "",
  timeout = 15,
  label = "",
} = {}) {
  const targetDir = path.resolve(String(dir || process.cwd()))
  if (!existsSync(targetDir)) {
    return { ok: false, error: `Target directory does not exist: ${targetDir}` }
  }
  if (!String(brief_text || "").trim()) {
    return { ok: false, error: "brief_text is required and cannot be empty" }
  }

  const boot = await ensureReadyOrBootstrap({ dir: targetDir, launchIfStopped: true, interactivePrompt: true })
  if (!boot.ok) {
    return boot
  }
  const helper = { ok: true, helperBin: boot.helper_bin }

  const stateDir = getStateDir()
  // Preflight 100k file cache guard (<2ms O(1) fingerprint fast path)
  await runCacheCleaner({ dir: targetDir }).catch(() => {})

  const finalBrief = buildProfiledBrief(brief_text, { profile, dir: targetDir, heavy })
  const timeoutMin = Math.max(1, Math.min(60, Number(timeout) || 15))
  const startedAt = Date.now()

  const retryDelays = [1500, 4000]
  let attempt = 0
  let lastRes = null

  while (true) {
    const res = await runGeminiTaskNative({
      dir: targetDir,
      briefText: finalBrief,
      convId: conv_id || "",
      timeoutMin,
      stateDir,
      helperBin: helper.helperBin,
    })
    lastRes = res
    const errMsg = String(res.error || "")
    const isNotConnected = /不在任何已连接父目录|not inside any connected|setup-roots|connect-folder/i.test(errMsg)
    const isScreenLocked = /锁定状态|screen_locked/i.test(errMsg)
    const isCode11Corrupted = res.exit_code === 11 && !isScreenLocked && /未能获取主窗口|main window|自引用/i.test(errMsg)
    const retryable = (res.exit_code === 13 && !isNotConnected) || isCode11Corrupted
    if (res.ok || !retryable || attempt >= retryDelays.length) {
      break
    }
    const healReason = isCode11Corrupted ? `retry_code11_${attempt + 1}` : `retry_code13_${attempt + 1}`
    await runAutoHeal({ dir: targetDir, reason: healReason }).catch(() => {})
    const jitter = 200 + Math.floor(Math.random() * 600)
    await sleep(retryDelays[attempt] + jitter)
    attempt += 1
  }

  const durationSec = Number(((Date.now() - startedAt) / 1000).toFixed(2))
  const resultPath = lastRes.result_path || ""
  let resultText = ""
  if (resultPath && existsSync(resultPath)) {
    try {
      resultText = readFileSync(resultPath, "utf8")
    } catch {}
  }

  const savedTokensEst = Math.round((finalBrief.length + resultText.length) / 3.2)
  const record = {
    ts: new Date().toISOString(),
    source: "magpie-gemini-desktop",
    ok: Boolean(lastRes.ok),
    dir: targetDir,
    label: label || profile || path.basename(targetDir),
    profile,
    heavy: Boolean(heavy),
    retries: attempt,
    duration_sec: durationSec,
    returncode: Number(lastRes.exit_code ?? (lastRes.ok ? 0 : 1)),
    conv_id: lastRes.conv_id || conv_id || "",
    result_path: resultPath,
    saved_tokens_est: savedTokensEst,
  }
  recordDispatchTelemetry(record)

  return {
    ...record,
    result: resultText,
    error: record.ok ? "" : String(lastRes.error || `exit code ${record.returncode}`).trim().slice(0, 1200),
  }
}

export function dispatchAsync(params = {}) {
  const targetDir = path.resolve(String(params.dir || process.cwd()))
  if (!existsSync(targetDir)) {
    return { ok: false, error: `Target directory does not exist: ${targetDir}` }
  }
  if (!String(params.brief_text || "").trim()) {
    return { ok: false, error: "brief_text is required and cannot be empty" }
  }

  const jobId = `mgd-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${crypto.randomBytes(3).toString("hex")}`
  const startedAt = new Date().toISOString()

  upsertJobRecord(jobId, {
    status: "running",
    dir: targetDir,
    label: params.label || params.profile || path.basename(targetDir),
    profile: params.profile || "",
    heavy: Boolean(params.heavy),
    started_at: startedAt,
  })

  const payloadPath = path.join(getStateDir(), `${jobId}.payload.json`)
  writeFileSync(payloadPath, JSON.stringify({ jobId, ...params, dir: targetDir }), "utf8")

  const workerPath = path.join(__dirname, "async-worker.mjs")
  let child
  try {
    child = spawn(process.execPath, [workerPath, payloadPath], {
      detached: true,
      stdio: "ignore",
      env: buildSubprocessEnv(),
      windowsHide: true,
    })
  } catch (err) {
    try {
      if (existsSync(payloadPath)) unlinkSync(payloadPath)
    } catch {}
    upsertJobRecord(jobId, {
      ok: false,
      status: "failed",
      finished_at: new Date().toISOString(),
      error: `Failed to spawn async worker: ${err?.message || err}`,
    })
    return { ok: false, job_id: jobId, status: "failed", error: `Failed to spawn async worker: ${err?.message || err}` }
  }

  child.on("error", (err) => {
    try {
      if (existsSync(payloadPath)) unlinkSync(payloadPath)
    } catch {}
    upsertJobRecord(jobId, (prev) =>
      prev.status === "running"
        ? {
            ok: false,
            status: "failed",
            finished_at: new Date().toISOString(),
            error: `Async worker spawn error: ${err?.message || err}`,
          }
        : {}
    )
  })
  child.unref()

  upsertJobRecord(jobId, { pid: child.pid || 0 })

  return {
    job_id: jobId,
    pid: child.pid || 0,
    status: "running",
    dir: targetDir,
    label: params.label || params.profile || path.basename(targetDir),
    profile: params.profile || "",
    heavy: Boolean(params.heavy),
    started_at: startedAt,
    hint: "Dispatched asynchronously to local official Gemini Desktop App. Call the collect tool with this job_id to inspect or collect results.",
  }
}

export async function collectJobs({ job_id = "", wait_sec = 0, include_full_result = true } = {}) {
  const waitMs = Math.max(0, Math.min(180, Number(wait_sec) || 0)) * 1000
  const deadline = Date.now() + waitMs

  if (!job_id) {
    const map = readJobsMap()
    const jobs = Object.values(map)
      .sort((a, b) => String(b.started_at || "").localeCompare(String(a.started_at || "")))
      .slice(0, 20)
      .map(({ result, ...rest }) => rest)
    return { count: jobs.length, jobs }
  }

  while (true) {
    const map = readJobsMap()
    let job = map[job_id]
    if (!job) return { ok: false, error: `Unknown job_id: ${job_id}` }
    if (job.status === "running" && job.pid > 0) {
      const startedMs = Date.parse(job.started_at || "")
      if (Number.isFinite(startedMs) && Date.now() - startedMs > 5000 && !isPidAlive(job.pid)) {
        // Re-check once after brief pause in case the worker just wrote its final status before exiting
        await sleep(150)
        const fresh = readJobsMap()[job_id]
        if (fresh && fresh.status !== "running") {
          job = fresh
        } else {
          job = upsertJobRecord(job_id, (prev) =>
            prev.status === "running"
              ? {
                  ok: false,
                  status: "failed",
                  finished_at: new Date().toISOString(),
                  error: `Async worker process (PID ${job.pid}) exited unexpectedly before reporting completion.`,
                }
              : {}
          )
        }
      }
    }
    if (job.status !== "running" || Date.now() >= deadline) {
      if (!include_full_result && job.result) {
        return { ...job, result: String(job.result).slice(0, 600) }
      }
      return job
    }
    await sleep(2000)
  }
}

function parseRowTimestampMs(row) {
  if (!row || typeof row !== "object") return NaN
  if (typeof row.ts === "number" && Number.isFinite(row.ts)) {
    return row.ts > 1e12 ? row.ts : row.ts * 1000
  }
  const raw = row.ts || row.iso || row.started_at || ""
  if (typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw.trim())) {
    const n = Number(raw.trim())
    return n > 1e12 ? n : n * 1000
  }
  return Date.parse(String(raw))
}

export async function getStats(days = 7) {
  const stateDir = getStateDir()
  const cutoff = Date.now() - Math.max(1, Number(days) || 7) * 86400 * 1000
  const logFile = path.join(stateDir, "magpie_metrics.jsonl")
  let total = 0
  let okCount = 0
  let totalSec = 0
  let savedTokens = 0
  const recent = []

  if (existsSync(logFile)) {
    const lines = readFileSync(logFile, "utf8").split(/\r?\n/).filter(Boolean)
    for (const line of lines) {
      try {
        const row = JSON.parse(line)
        const t = parseRowTimestampMs(row)
        if (Number.isFinite(t) && t < cutoff) continue
        total++
        if (row.ok) okCount++
        totalSec += Number(row.duration_sec || 0)
        savedTokens += Number(row.saved_tokens_est || 0)
        recent.push({
          ts: row.ts,
          ok: row.ok,
          label: row.label,
          duration_sec: row.duration_sec,
          saved_tokens_est: row.saved_tokens_est,
        })
      } catch {}
    }
  }

  let cacheFilesFreed = 0
  let cacheMbFreed = 0
  const cacheLog = path.join(stateDir, "cache_cleanup.jsonl")
  if (existsSync(cacheLog)) {
    for (const line of readFileSync(cacheLog, "utf8").split(/\r?\n/).filter(Boolean)) {
      try {
        const row = JSON.parse(line)
        const t = parseRowTimestampMs(row)
        if (Number.isFinite(t) && t < cutoff) continue
        cacheFilesFreed += Number(row.files_freed ?? row.freed_files ?? 0)
        cacheMbFreed += row.freed_mb != null ? Number(row.freed_mb) : Number(row.bytes_freed || 0) / 1048576
      } catch {}
    }
  }

  let healRuns = 0
  let healRecovered = 0
  const healLog = path.join(stateDir, "auto_heal.jsonl")
  if (existsSync(healLog)) {
    for (const line of readFileSync(healLog, "utf8").split(/\r?\n/).filter(Boolean)) {
      try {
        const row = JSON.parse(line)
        const t = parseRowTimestampMs(row)
        if (Number.isFinite(t) && t < cutoff) continue
        healRuns++
        if (row.healed || (Array.isArray(row.actions) && row.actions.length > 0)) healRecovered++
      } catch {}
    }
  }

  let statsCacheDir = ""
  try {
    const poolFile = path.join(stateDir, "conv_pool.json")
    if (existsSync(poolFile)) {
      const poolData = JSON.parse(readFileSync(poolFile, "utf8"))
      const convs = poolData?.conversations && typeof poolData.conversations === "object" ? Object.values(poolData.conversations) : []
      const firstMount = convs.find((c) => c && typeof c.mount_dir === "string" && existsSync(c.mount_dir))?.mount_dir
      if (firstMount) statsCacheDir = firstMount
    }
  } catch {}
  const cacheStatus = await runCacheCleaner({ dir: statsCacheDir, dryRun: true }).catch(() => null)
  return {
    days: Math.max(1, Number(days) || 7),
    total_jobs: total,
    ok_jobs: okCount,
    success_rate_pct: total ? Number(((okCount / total) * 100).toFixed(1)) : 0,
    total_offload_sec: Number(totalSec.toFixed(1)),
    saved_tokens_est: savedTokens,
    cache_freed_files: cacheFilesFreed,
    cache_freed_mb: Number(cacheMbFreed.toFixed(1)),
    heal_runs: healRuns,
    heal_recovered: healRecovered,
    cache_guard: cacheStatus,
    recent_jobs: recent.slice(-8),
  }
}

export async function runDoctor({ compile = false } = {}) {
  const helper = ensureHelperBinary({ compile })

  const geminiInstalled = isGeminiDesktopInstalled()

  let helperCheck = await checkViaDaemon().catch(() => null)
  let usedDaemon = Boolean(helperCheck?.daemon_mode)
  if (!helperCheck && helper.ok) {
    const direct = await callHelperJson("check", [], {
      helperBin: helper.helperBin,
      stateDir: getStateDir(),
      timeoutMs: 6000,
      skipDaemon: true,
    }).catch(() => null)
    helperCheck = direct?.data || null
    // Auto-start resident micro-kernel daemon once host is already trusted (or on Windows)
    if (helperCheck && (IS_WIN || helperCheck.trusted === true)) {
      const pong = await ensureResidentDaemonBestEffort(helper.helperBin).catch(() => null)
      if (pong?.daemon_mode) {
        usedDaemon = true
        helperCheck = { ...helperCheck, daemon_mode: true, daemon_pid: pong.daemon_pid }
      }
    }
  }

  // When invoked from Magpie's plugin-work cwd, prefer the first connected Gemini mount root (fallback to conv_pool.json)
  const poolMounts = Array.isArray(helperCheck?.connected_folders) ? helperCheck.connected_folders : []
  let cacheDir = poolMounts.length ? poolMounts[0] : ""
  if (!cacheDir) {
    try {
      const poolFile = path.join(getStateDir(), "conv_pool.json")
      if (existsSync(poolFile)) {
        const poolData = JSON.parse(readFileSync(poolFile, "utf8"))
        const convs = poolData?.conversations && typeof poolData.conversations === "object" ? Object.values(poolData.conversations) : []
        const firstMount = convs.find((c) => c && typeof c.mount_dir === "string" && existsSync(c.mount_dir))?.mount_dir
        if (firstMount) cacheDir = firstMount
      }
    } catch {}
  }
  const cacheCheck = await runCacheCleaner({ dir: cacheDir, dryRun: true }).catch((e) => ({ ok: false, error: String(e) }))
  const manualSteps = []
  if (!geminiInstalled) {
    manualSteps.push(
      IS_MAC
        ? "Install official Google Gemini Desktop App for macOS (https://gemini.google.com/app/download) and sign in."
        : "Install official Google Gemini Desktop App for Windows (https://gemini.google.com/app/download) and sign in."
    )
  }
  if (!helper.ok) {
    manualSteps.push(
      IS_MAC
        ? "Run `npx magpie-gemini-desktop doctor --compile` (requires Xcode Command Line Tools: `xcode-select --install`)."
        : "Run `npx magpie-gemini-desktop doctor --compile` to build gemini-uia-helper.exe via built-in .NET csc.exe."
    )
  }
  const accessibilityTrusted = IS_MAC ? helperCheck?.trusted ?? null : true
  if (IS_MAC && helper.ok && accessibilityTrusted === false) {
    manualSteps.push(
      `Grant macOS Accessibility permission to /Applications/magpie.app (or run setup tool to auto-open System Settings -> Privacy & Security -> Accessibility), then restart Magpie.`
    )
  }

  return {
    ok: helper.ok && geminiInstalled && accessibilityTrusted !== false,
    platform: process.platform,
    runtime: "native-node-zero-python",
    node_version: process.version,
    python_required: false,
    daemon_mode: usedDaemon,
    daemon_pid: helperCheck?.daemon_pid ?? null,
    backend_mode: helperCheck?.backend_mode ?? null,
    active_user_alias: helperCheck?.active_user_alias ?? null,
    connected_folders: poolMounts,
    gemini_desktop_installed: geminiInstalled,
    gemini_running: helperCheck?.gemini_running ?? null,
    accessibility_trusted: accessibilityTrusted,
    helper_bin: helper.helperBin,
    helper_ready: helper.ok,
    helper_compiled_now: Boolean(helper.compiled),
    helper_error: helper.error || "",
    state_dir: getStateDir(),
    cache_guard: cacheCheck,
    manual_steps_needed: manualSteps,
  }
}
