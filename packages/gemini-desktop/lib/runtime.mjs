import { spawn } from "node:child_process"
import crypto from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ensureMountUnderLimit, isSubpath, normPathKey } from "./cache-guard.mjs"
import { callHelperJson, parseTrailingJson } from "./helper-rpc.mjs"
import { loadPool, runNativeAutoHeal } from "./pool-heal.mjs"
import { getPoolStatusNative, runGeminiTaskNative } from "./runner.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const PKG_ROOT = path.resolve(__dirname, "..")
export const TEMPLATES_BRAIN_DIR = path.join(PKG_ROOT, "templates", "ga-brain")
export const IS_WIN = process.platform === "win32"
export const IS_MAC = process.platform === "darwin"

const PROFILE_FILES = {
  image: "TASTE-IMAGE.md",
  media: "TASTE-MEDIA.md",
  search: "TASTE-SEARCH.md",
  youtube: "TASTE-YOUTUBE.md",
  ui: "TASTE-UI.md",
  xpost: "TASTE-XPOST.md",
}

const HELPER_INSTALL_HINT =
  "External Gemini Desktop helper binary not found. Install the open-source native helper (gemini-ax-helper on macOS / gemini-uia-helper.exe on Windows) or set GEMINI_DESKTOP_HELPER_BIN to its absolute path. This Magpie tools package never compiles source code or spawns resident daemons at runtime."

export function getStateDir() {
  if (process.env.GEMINI_APP_RUN_STATE_DIR) return process.env.GEMINI_APP_RUN_STATE_DIR
  if (IS_WIN) {
    const base = process.env.LOCALAPPDATA || os.tmpdir()
    return path.join(base, "antigravity-turbo", "state")
  }
  return "/tmp/gemini-app-run-state"
}

/**
 * Locate a pre-installed external Gemini Desktop native helper binary.
 * Read-only discovery only — NEVER downloads, compiles, or launches daemons.
 */
export function resolveHelperBinPath() {
  const override = (process.env.GEMINI_DESKTOP_HELPER_BIN || "").trim()
  if (override) return override

  const binName = IS_WIN ? "gemini-uia-helper.exe" : "gemini-ax-helper"
  const candidates = []

  if (IS_WIN) {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
    candidates.push(path.join(localAppData, "antigravity-turbo", "core", binName))
    candidates.push(path.join(localAppData, "geminidock", "core", binName))
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", "antigravity-turbo", "core", binName))
    candidates.push(path.join(os.homedir(), ".local", "share", "geminidock", "core", binName))
    candidates.push(path.join(os.homedir(), ".local", "bin", binName))
  }

  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return candidates[0]
}

export function checkHelperBinary() {
  const binPath = resolveHelperBinPath()
  if (binPath && existsSync(binPath)) {
    return { ok: true, bin: binPath, error: "" }
  }
  return { ok: false, bin: binPath, error: HELPER_INSTALL_HINT }
}

export function findGaBrainDir(startDir) {
  let cur = path.resolve(startDir || process.cwd())
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(cur, ".ga-brain")
    if (existsSync(candidate)) return candidate
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return existsSync(TEMPLATES_BRAIN_DIR) ? TEMPLATES_BRAIN_DIR : ""
}

export function buildProfiledBrief(briefText, { profile = "", dir = "", heavy = false } = {}) {
  let text = String(briefText || "").trim()
  if (!text) return ""

  const prof = String(profile || "").trim().toLowerCase()
  const brainDir = findGaBrainDir(dir)
  const pointers = []
  if (brainDir) {
    const proto = path.join(brainDir, "PROTOCOL.md")
    if (existsSync(proto) && !text.includes("PROTOCOL.md")) {
      pointers.push(`- 必须遵守协同与精简回执协议：${proto}`)
    }
    const tasteFile = PROFILE_FILES[prof]
    if (tasteFile) {
      const tp = path.join(brainDir, tasteFile)
      if (existsSync(tp) && !text.includes(tasteFile)) {
        pointers.push(`- 必须先用 client:view_file 读取并严格遵守品味规范：${tp}`)
      }
    }
  }
  if (pointers.length > 0) {
    text = `[先读本机外脑规范再动手]\n${pointers.join("\n")}\n\n${text}`
  }
  if (heavy && !text.startsWith("[重]")) {
    text = `[重] ${text}`
  }
  return text
}

export { parseTrailingJson }

function jobsRegistryPath() {
  return path.join(getStateDir(), "magpie_jobs.json")
}

function readJobsRegistry() {
  const p = jobsRegistryPath()
  if (!existsSync(p)) return {}
  try {
    return JSON.parse(readFileSync(p, "utf8")) || {}
  } catch {
    return {}
  }
}

function writeJobsRegistry(obj) {
  const p = jobsRegistryPath()
  mkdirSync(path.dirname(p), { recursive: true })
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8")
  renameSync(tmp, p)
}

export function upsertJobRecord(jobId, patch) {
  const jobs = readJobsRegistry()
  const prev = jobs[jobId] || {}
  jobs[jobId] = { ...prev, ...patch, job_id: jobId }
  const entries = Object.entries(jobs)
  if (entries.length > 60) {
    entries.sort((a, b) => String(b[1]?.started_at || "").localeCompare(String(a[1]?.started_at || "")))
    const trimmed = Object.fromEntries(entries.slice(0, 60))
    writeJobsRegistry(trimmed)
    return trimmed[jobId]
  }
  writeJobsRegistry(jobs)
  return jobs[jobId]
}

function appendMetrics(record) {
  try {
    const dir = getStateDir()
    mkdirSync(dir, { recursive: true })
    appendFileSync(path.join(dir, "magpie_metrics.jsonl"), `${JSON.stringify(record)}\n`, "utf8")
  } catch {}
}

export function isGeminiDesktopInstalled() {
  if (IS_MAC) {
    return existsSync("/Applications/Gemini.app") || existsSync(path.join(os.homedir(), "Applications", "Gemini.app"))
  }
  if (IS_WIN) {
    const localAppData = process.env.LOCALAPPDATA || ""
    const programFiles = process.env.ProgramFiles || "C:\\Program Files"
    const candidates = [
      path.join(localAppData, "Google", "Gemini", "Application", "Gemini.exe"),
      path.join(localAppData, "Programs", "Google", "Gemini", "Gemini.exe"),
      path.join(programFiles, "Google", "Gemini", "Gemini.exe"),
    ]
    return candidates.some((p) => existsSync(p))
  }
  return false
}

export async function runCacheCleaner({ dir = "", dryRun = false, force = false } = {}) {
  return ensureMountUnderLimit(dir || process.cwd(), {
    dryRun,
    force,
    stateDir: getStateDir(),
  })
}

export async function runAutoHeal({ dir = "", forceCache = false, unpause = false, reason = "magpie" } = {}) {
  const helper = checkHelperBinary()
  const res = await runNativeAutoHeal({
    helperBin: helper.ok ? helper.bin : "",
    stateDir: getStateDir(),
    targetDir: dir || "",
    forceCache,
    unpause,
    reason,
  })
  return { ok: res?.ok !== false, ...(res && typeof res === "object" ? res : {}) }
}

export async function getPoolStatus() {
  const stateDir = getStateDir()
  const helper = checkHelperBinary()

  let mounts = []
  let activeUser = ""
  let geminiRunning = false
  let accessibilityTrusted = false
  if (helper.ok) {
    const chk = await callHelperJson("check", [], { helperBin: helper.bin, timeoutMs: 10_000, stateDir })
    const d = chk?.data || {}
    mounts = Array.isArray(d.connected_folders) ? d.connected_folders : []
    activeUser = String(d.active_user || "")
    geminiRunning = Boolean(d.running)
    accessibilityTrusted = Boolean(d.trusted)
  }

  const summary = await getPoolStatusNative({ stateDir })
  return {
    ok: helper.ok,
    platform: process.platform,
    runtime: "pure-node-oneshot",
    state_dir: stateDir,
    helper_bin: helper.bin,
    helper_ready: helper.ok,
    helper_error: helper.ok ? "" : helper.error,
    gemini_installed: isGeminiDesktopInstalled(),
    gemini_running: geminiRunning,
    accessibility_trusted: accessibilityTrusted,
    active_user: activeUser,
    connected_folders: mounts,
    pool: summary,
  }
}

export async function dispatchSync({
  dir = "",
  brief_text = "",
  profile = "",
  heavy = false,
  conv_id = "",
  timeout = 15,
  label = "",
} = {}) {
  const targetDir = path.resolve(dir || process.cwd())
  if (!existsSync(targetDir)) {
    return { ok: false, error: `Workspace directory does not exist: ${targetDir}` }
  }

  const helper = checkHelperBinary()
  if (!helper.ok) {
    return {
      ok: false,
      helper_ready: false,
      helper_bin: helper.bin,
      error: helper.error,
    }
  }

  const finalBrief = buildProfiledBrief(brief_text, { profile, dir: targetDir, heavy })
  if (!finalBrief) {
    return { ok: false, error: "brief_text is required" }
  }

  const stateDir = getStateDir()
  const t0 = Date.now()
  const timeoutMin = Math.max(1, Math.min(60, Number(timeout || 15)))

  let res = await runGeminiTaskNative({
    helperBin: helper.bin,
    stateDir,
    dir: targetDir,
    briefText: finalBrief,
    convId: conv_id || "",
    timeoutMin,
  })

  if (!res.ok && res.exit_code === 13) {
    await runNativeAutoHeal({ helperBin: helper.bin, stateDir, targetDir, forceCache: false, unpause: true, reason: "retry-code-13" })
    res = await runGeminiTaskNative({
      helperBin: helper.bin,
      stateDir,
      dir: targetDir,
      briefText: finalBrief,
      convId: conv_id || "",
      timeoutMin,
    })
  }

  let resultText = String(res.result_text || res.result || res.content || "")
  if (!resultText && res.result_path && existsSync(res.result_path)) {
    try {
      resultText = readFileSync(res.result_path, "utf8")
    } catch {}
  }
  const durationSec = Math.round(((Date.now() - t0) / 1000) * 100) / 100
  const savedTokensEst = Math.max(1, Math.round((finalBrief.length + resultText.length) / 3))

  const record = {
    ts: new Date().toISOString(),
    source: "magpie-gemini-desktop",
    ok: Boolean(res.ok),
    dir: targetDir,
    label: label || path.basename(targetDir),
    profile: String(profile || ""),
    heavy: Boolean(heavy),
    duration_sec: durationSec,
    returncode: res.exit_code ?? (res.ok ? 0 : 1),
    conv_id: res.conv_id || "",
    result_path: res.result_path || "",
    saved_tokens_est: savedTokensEst,
  }
  appendMetrics(record)

  return {
    ...record,
    result: resultText,
    error: res.error || "",
  }
}

export function dispatchAsync(params = {}) {
  const targetDir = path.resolve(params.dir || process.cwd())
  if (!existsSync(targetDir)) {
    return { ok: false, error: `Workspace directory does not exist: ${targetDir}` }
  }
  const helper = checkHelperBinary()
  if (!helper.ok) {
    return {
      ok: false,
      helper_ready: false,
      helper_bin: helper.bin,
      error: helper.error,
    }
  }
  const brief = String(params.brief_text || "").trim()
  if (!brief) {
    return { ok: false, error: "brief_text is required" }
  }

  const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14)
  const jobId = `mgd-${ts}-${crypto.randomBytes(3).toString("hex")}`
  const stateDir = getStateDir()
  mkdirSync(stateDir, { recursive: true })
  const payloadFile = path.join(stateDir, `${jobId}.payload.json`)
  writeFileSync(
    payloadFile,
    JSON.stringify({
      jobId,
      dir: targetDir,
      brief_text: brief,
      profile: params.profile || "",
      heavy: Boolean(params.heavy),
      conv_id: params.conv_id || "",
      timeout: params.timeout || 15,
      label: params.label || path.basename(targetDir),
    }),
    "utf8"
  )

  upsertJobRecord(jobId, {
    status: "running",
    dir: targetDir,
    label: params.label || path.basename(targetDir),
    profile: String(params.profile || ""),
    heavy: Boolean(params.heavy),
    started_at: new Date().toISOString(),
  })

  const workerPath = path.join(__dirname, "async-worker.mjs")
  const child = spawn(process.execPath, [workerPath, payloadFile], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: process.env,
  })
  child.unref()
  upsertJobRecord(jobId, { pid: child.pid })

  return {
    ok: true,
    status: "dispatched",
    job_id: jobId,
    pid: child.pid,
    dir: targetDir,
    profile: String(params.profile || ""),
    heavy: Boolean(params.heavy),
  }
}

export async function collectJobs({ job_id = "", wait_sec = 0, include_full_result = true } = {}) {
  const maxWaitMs = Math.max(0, Math.min(40_000, Number(wait_sec || 0) * 1000))
  const deadline = Date.now() + maxWaitMs

  const readOne = (id) => {
    const jobs = readJobsRegistry()
    const rec = jobs[id]
    if (!rec) return { ok: false, error: `Unknown job_id: ${id}` }
    if (rec.status === "running" && rec.pid) {
      let alive = false
      try {
        process.kill(rec.pid, 0)
        alive = true
      } catch {}
      if (!alive) {
        return upsertJobRecord(id, {
          status: "failed",
          ok: false,
          error: "Worker process exited unexpectedly before writing result.",
          finished_at: new Date().toISOString(),
        })
      }
    }
    if (!include_full_result && rec.result && rec.result.length > 400) {
      return { ...rec, result: `${rec.result.slice(0, 400)}...` }
    }
    return rec
  }

  if (job_id) {
    let rec = readOne(job_id)
    while (rec.status === "running" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 800))
      rec = readOne(job_id)
    }
    return rec
  }

  const jobs = readJobsRegistry()
  const list = Object.values(jobs).sort((a, b) =>
    String(b.started_at || "").localeCompare(String(a.started_at || ""))
  )
  return {
    ok: true,
    count: list.length,
    running: list.filter((j) => j.status === "running").length,
    jobs: list.slice(0, 20).map((j) => ({
      job_id: j.job_id,
      status: j.status,
      ok: j.ok,
      profile: j.profile,
      label: j.label,
      duration_sec: j.duration_sec,
      result_path: j.result_path,
      started_at: j.started_at,
    })),
  }
}

export async function getStats(days = 7) {
  const stateDir = getStateDir()
  const cutoff = Date.now() - Math.max(1, Number(days || 7)) * 86_400_000

  const readJsonl = (filename) => {
    const p = path.join(stateDir, filename)
    if (!existsSync(p)) return []
    const lines = readFileSync(p, "utf8").split(/\r?\n/).filter(Boolean)
    const out = []
    for (const line of lines) {
      try {
        const obj = JSON.parse(line)
        const tsMs = typeof obj.ts === "number" ? (obj.ts < 1e12 ? obj.ts * 1000 : obj.ts) : Date.parse(obj.ts || "")
        if (!Number.isNaN(tsMs) && tsMs >= cutoff) out.push(obj)
      } catch {}
    }
    return out
  }

  const metrics = readJsonl("magpie_metrics.jsonl")
  const cleanups = readJsonl("cache_cleanup.jsonl")
  const heals = readJsonl("auto_heal.jsonl")

  const total = metrics.length
  const succeeded = metrics.filter((m) => m.ok).length
  const totalDurationSec = Math.round(metrics.reduce((s, m) => s + Number(m.duration_sec || 0), 0) * 10) / 10
  const savedTokensEst = metrics.reduce((s, m) => s + Number(m.saved_tokens_est || 0), 0)
  const filesPruned = cleanups.reduce((s, c) => s + Number(c.files_deleted || 0), 0)

  const pool = loadPool(stateDir)
  const slots = Object.keys(pool.conversations || {}).length

  return {
    ok: true,
    window_days: Number(days || 7),
    total_jobs: total,
    succeeded_jobs: succeeded,
    success_rate_pct: total > 0 ? Math.round((succeeded / total) * 1000) / 10 : 100,
    total_duration_sec: totalDurationSec,
    saved_tokens_est: savedTokensEst,
    active_pool_slots: slots,
    cache_cleanups: cleanups.length,
    cache_files_pruned: filesPruned,
    auto_heals: heals.length,
  }
}

export async function runDoctor() {
  const helper = checkHelperBinary()
  const stateDir = getStateDir()
  const installed = isGeminiDesktopInstalled()

  let running = false
  let trusted = false
  let connectedFolders = []
  let activeUser = ""

  if (helper.ok) {
    const chk = await callHelperJson("check", [], { helperBin: helper.bin, timeoutMs: 10_000, stateDir })
    const d = chk?.data || {}
    running = Boolean(d.running)
    trusted = Boolean(d.trusted)
    connectedFolders = Array.isArray(d.connected_folders) ? d.connected_folders : []
    activeUser = String(d.active_user || "")
  }

  const ok = Boolean(helper.ok && installed && running && trusted && connectedFolders.length > 0)
  return {
    ok,
    platform: process.platform,
    runtime: "pure-node-oneshot",
    helper_bin: helper.bin,
    helper_ready: helper.ok,
    helper_error: helper.ok ? "" : helper.error,
    gemini_desktop_installed: installed,
    gemini_running: running,
    accessibility_trusted: trusted,
    active_user: activeUser,
    connected_folders: connectedFolders,
    state_dir: stateDir,
    pool_file: path.join(stateDir, "conv_pool.json"),
  }
}
