import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import https from "node:https"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = path.resolve(__dirname, "..")

export const DEFAULT_GITHUB_REPO = "https://github.com/keepliu28/magpie-gemini-desktop.git"
export const DEFAULT_VERSION_URL =
  process.env.MAGPIE_GEMINI_VERSION_URL ||
  "https://raw.githubusercontent.com/keepliu28/magpie-gemini-desktop/main/VERSION"
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const NOTIFY_INTERVAL_MS = 24 * 60 * 60 * 1000

function getStateDir(env = process.env) {
  const custom = (env.GEMINI_APP_RUN_STATE_DIR || "").trim()
  if (custom) return custom
  return process.platform === "win32"
    ? path.join(env.LOCALAPPDATA || os.tmpdir(), "antigravity-turbo", "state")
    : "/tmp/gemini-app-run-state"
}

export function getUpdateCachePath(stateDir = "") {
  return path.join(stateDir || getStateDir(), "magpie_update_cache.json")
}

export function parseSemver(ver) {
  const clean = String(ver || "").trim().replace(/^v/i, "")
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

export function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1
  }
  return 0
}

export function readLocalPluginVersion(pkgRoot = PKG_ROOT) {
  const verFile = path.join(pkgRoot, "VERSION")
  if (existsSync(verFile)) {
    const v = readFileSync(verFile, "utf8").trim()
    if (parseSemver(v)) return v
  }
  const pkgFile = path.join(pkgRoot, "package.json")
  if (existsSync(pkgFile)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgFile, "utf8"))
      if (parseSemver(parsed?.version)) return String(parsed.version).trim()
    } catch {}
  }
  return "1.1.0"
}

export function readUpdateCache(cachePath = "") {
  const p = cachePath || getUpdateCachePath()
  if (!existsSync(p)) return {}
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8"))
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

export function writeUpdateCache(data, cachePath = "") {
  const p = cachePath || getUpdateCachePath()
  try {
    mkdirSync(path.dirname(p), { recursive: true })
    writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`, "utf8")
  } catch {}
}

export function fetchRemoteVersion(url = DEFAULT_VERSION_URL, timeoutMs = 3500) {
  return new Promise((resolve) => {
    try {
      const req = https.get(
        url,
        {
          headers: { "User-Agent": "magpie-gemini-desktop-updater" },
          timeout: timeoutMs,
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume()
            resolve(null)
            return
          }
          let body = ""
          res.setEncoding("utf8")
          res.on("data", (chunk) => {
            body += chunk
            if (body.length > 2048) req.destroy()
          })
          res.on("end", () => {
            const trimmed = body.trim()
            if (parseSemver(trimmed.split(/\r?\n/)[0])) {
              resolve(trimmed.split(/\r?\n/)[0].trim())
              return
            }
            try {
              const pkg = JSON.parse(trimmed)
              if (parseSemver(pkg?.version)) {
                resolve(String(pkg.version).trim())
                return
              }
            } catch {}
            resolve(null)
          })
        }
      )
      req.on("timeout", () => {
        req.destroy()
        resolve(null)
      })
      req.on("error", () => resolve(null))
    } catch {
      resolve(null)
    }
  })
}

export function evaluateUpdateState({
  localVersion,
  cache,
  nowMs = Date.now(),
  notifyIntervalMs = NOTIFY_INTERVAL_MS,
} = {}) {
  const current = localVersion || readLocalPluginVersion()
  const latest = String(cache?.latestVersion || "").trim()
  const hasUpdate = Boolean(latest && compareSemver(latest, current) > 0)
  if (!hasUpdate) {
    return {
      has_update: false,
      should_notify: false,
      current_version: current,
      latest_version: latest || current,
    }
  }
  const lastAt = Number(cache?.lastNotifiedAt || 0)
  const lastVer = String(cache?.lastNotifiedVersion || "")
  const neverNotified = !lastAt || !parseSemver(lastVer)
  const shouldNotify = neverNotified || nowMs - lastAt >= notifyIntervalMs || compareSemver(latest, lastVer) > 0
  return {
    has_update: true,
    should_notify: shouldNotify,
    current_version: current,
    latest_version: latest,
    message_zh: `检测到 magpie-gemini-desktop 新版 v${latest}（当前 v${current}）。只需说「升级 Magpie 插件并跑冒烟测试」或运行 \`npx magpie-gemini-desktop upgrade\` 即可一键更新。`,
    message_en: `Update available for magpie-gemini-desktop: v${latest} (current v${current}). Say "upgrade magpie-gemini-desktop" or run \`npx magpie-gemini-desktop upgrade\`.`,
  }
}

export function getCachedUpdateNotice({ stateDir = "", markNotified = true, nowMs = Date.now() } = {}) {
  if (process.env.MAGPIE_GEMINI_NO_UPDATE_CHECK === "1") {
    return { has_update: false, should_notify: false, current_version: readLocalPluginVersion() }
  }
  const cachePath = getUpdateCachePath(stateDir)
  const cache = readUpdateCache(cachePath)
  const res = evaluateUpdateState({
    localVersion: readLocalPluginVersion(),
    cache,
    nowMs,
  })
  if (res.has_update && res.should_notify && markNotified) {
    writeUpdateCache(
      {
        ...cache,
        lastNotifiedAt: nowMs,
        lastNotifiedVersion: res.latest_version,
      },
      cachePath
    )
  }
  return res
}

export async function checkForUpdates({
  force = false,
  url = DEFAULT_VERSION_URL,
  stateDir = "",
  nowMs = Date.now(),
} = {}) {
  const cachePath = getUpdateCachePath(stateDir)
  const prev = readUpdateCache(cachePath)
  const localVersion = readLocalPluginVersion()
  const fresh = !force && Number(prev.checkedAt || 0) > 0 && nowMs - Number(prev.checkedAt || 0) < CHECK_INTERVAL_MS

  if (fresh) {
    return {
      ok: true,
      from_cache: true,
      checked_at: prev.checkedAt,
      ...evaluateUpdateState({ localVersion, cache: prev, nowMs }),
    }
  }

  const latest = await fetchRemoteVersion(url)
  const nextCache = {
    ...prev,
    checkedAt: nowMs,
    ...(latest ? { latestVersion: latest } : {}),
  }
  writeUpdateCache(nextCache, cachePath)

  return {
    ok: true,
    from_cache: false,
    fetched: Boolean(latest),
    checked_at: nowMs,
    ...evaluateUpdateState({ localVersion, cache: nextCache, nowMs }),
  }
}

export function scheduleBackgroundUpdateCheck({ stateDir = "", env = process.env, execArgv = process.execArgv } = {}) {
  if (env.MAGPIE_GEMINI_NO_UPDATE_CHECK === "1") return false
  if (env.CI === "1" || env.CI === "true" || env.NODE_ENV === "test" || env.NODE_TEST_CONTEXT) return false
  if (Array.isArray(execArgv) && execArgv.some((a) => a === "--test" || String(a).startsWith("--test-"))) return false

  const cachePath = getUpdateCachePath(stateDir)
  const cache = readUpdateCache(cachePath)
  const nowMs = Date.now()
  if (Number(cache.checkedAt || 0) > 0 && nowMs - Number(cache.checkedAt || 0) < CHECK_INTERVAL_MS) {
    return false
  }

  const cliPath = path.join(PKG_ROOT, "bin", "magpie-gemini-desktop.mjs")
  if (!existsSync(cliPath)) return false

  try {
    const child = spawn(process.execPath, [cliPath, "check-update", "--quiet"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...env, ...(stateDir ? { GEMINI_APP_RUN_STATE_DIR: stateDir } : {}) },
    })
    child.on("error", () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

export function locateRepoOrInstallDir({ stateDir = "" } = {}) {
  const dir = stateDir || getStateDir()
  const metaPath = path.join(dir, "install-meta.json")
  const candidates = []
  if (existsSync(metaPath)) {
    try {
      const m = JSON.parse(readFileSync(metaPath, "utf8"))
      if (m?.repoDir) candidates.push(String(m.repoDir))
    } catch {}
  }
  candidates.push(PKG_ROOT)
  if (process.platform === "win32") {
    candidates.push(path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "magpie-gemini-desktop", "src"))
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", "magpie-gemini-desktop", "src"))
  }
  for (const c of candidates) {
    if (c && existsSync(path.join(c, ".git"))) return c
  }
  return ""
}

export function saveInstallMeta({ repoDir = PKG_ROOT, installMode = "github", stateDir = "" } = {}) {
  const dir = stateDir || getStateDir()
  const metaPath = path.join(dir, "install-meta.json")
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      metaPath,
      `${JSON.stringify(
        {
          repoDir,
          pkgRoot: PKG_ROOT,
          installMode,
          version: readLocalPluginVersion(repoDir),
          repoUrl: DEFAULT_GITHUB_REPO,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      )}\n`,
      "utf8"
    )
  } catch {}
}

export async function runSelfUpgrade({
  dryRun = false,
  runSmokeFn = null,
  runDoctorFn = null,
  wireClientsFn = null,
  stateDir = "",
} = {}) {
  const beforeVer = readLocalPluginVersion()
  const repoDir = locateRepoOrInstallDir({ stateDir })
  const checkRes = await checkForUpdates({ force: true, stateDir }).catch(() => ({
    current_version: beforeVer,
    latest_version: beforeVer,
    has_update: false,
  }))

  const plan = []
  if (repoDir) {
    plan.push(`git -C ${JSON.stringify(repoDir)} pull --ff-only origin main`)
  } else {
    plan.push("npm install -g magpie-gemini-desktop@latest")
  }
  plan.push("Recompile native macOS/Windows helper if changed")
  plan.push("Re-wire detected AI clients (rules + /magpie-gemini-desktop + /ga)")
  plan.push("Run full smoke test")

  if (dryRun) {
    return {
      ok: true,
      dry_run: true,
      install_source: repoDir ? "git" : "npm",
      repo_dir: repoDir || null,
      before_version: beforeVer,
      latest_version: checkRes.latest_version,
      has_update: Boolean(checkRes.has_update),
      planned_steps: plan,
    }
  }

  let updateMethod = "none"
  let gitOutput = ""
  if (repoDir) {
    const pull = spawnSync("git", ["-C", repoDir, "pull", "--ff-only", "origin", "main"], {
      encoding: "utf8",
      timeout: 30000,
      windowsHide: true,
    })
    gitOutput = (pull.stdout || pull.stderr || "").trim()
    if (pull.status !== 0) {
      return {
        ok: false,
        install_source: "git",
        repo_dir: repoDir,
        before_version: beforeVer,
        error: `git pull --ff-only failed: ${gitOutput || `exit ${pull.status}`}`,
        hint: `Inspect local changes in ${repoDir} or run git status.`,
      }
    }
    updateMethod = "git_pull"
  } else {
    const npmBin = process.platform === "win32" ? "npm.cmd" : "npm"
    const upd = spawnSync(npmBin, ["install", "-g", "magpie-gemini-desktop@latest"], {
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
    })
    gitOutput = (upd.stdout || upd.stderr || "").trim()
    if (upd.status !== 0) {
      return {
        ok: false,
        install_source: "npm",
        before_version: beforeVer,
        error: `npm install failed: ${gitOutput || `exit ${upd.status}`}`,
        hint: `Run \`npx magpie-gemini-desktop@latest\` or \`git clone ${DEFAULT_GITHUB_REPO}\` and re-run install script.`,
      }
    }
    updateMethod = "npm_global"
  }

  const afterVer = readLocalPluginVersion(repoDir || PKG_ROOT)
  const doctorRes = runDoctorFn ? await runDoctorFn({ compile: true }).catch((e) => ({ ok: false, error: String(e) })) : null
  const wireRes = wireClientsFn ? wireClientsFn({ dryRun: false }) : null
  const smokeRes = runSmokeFn ? await runSmokeFn({ fix: true, live: false }).catch((e) => ({ ok: false, error: String(e) })) : null

  writeUpdateCache(
    {
      checkedAt: Date.now(),
      latestVersion: afterVer,
      lastNotifiedVersion: afterVer,
    },
    getUpdateCachePath(stateDir)
  )

  return {
    ok: smokeRes ? Boolean(smokeRes.ok) : true,
    update_method: updateMethod,
    repo_dir: repoDir || null,
    before_version: beforeVer,
    after_version: afterVer,
    git_output: gitOutput,
    doctor_ok: doctorRes?.ok ?? null,
    wired_clients: wireRes?.wired_clients || [],
    smoke: smokeRes,
    message_zh:
      smokeRes?.ok !== false
        ? `已完成升级（v${beforeVer} → v${afterVer}）并通过冒烟自检，所有客户端规则与斜杠已同步最新。`
        : `代码已更新（v${beforeVer} → v${afterVer}），但冒烟自检发现需关注项，请按 smoke 指引处理。`,
  }
}
