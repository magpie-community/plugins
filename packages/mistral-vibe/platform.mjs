// Where the plugin keeps its own files, and which vibe-acp it runs.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const VIBE_VERSION = "3.2.0"
// Oldest vibe-acp this plugin runs on: enable_model_catalog is on by default
// (v3.1.2 and older only know mistral-medium-3.5 and refuse every catalog
// model with "Unknown model"), _rewind/to keeps prompt cache affinity, and
// VIBE_INCLUDE_COMMIT_SIGNATURE turns off Vibe's commit trailer.
export const MIN_VIBE_VERSION = "3.2.0"

export function parseVersion(value) {
  const m = /\bv?(\d+)\.(\d+)\.(\d+)\b/.exec(String(value ?? "").trim())
  return m ? m.slice(1).map(Number) : null
}

// vibeTooOld is true when version is strictly older than MIN_VIBE_VERSION.
// Unparseable or missing versions return false so a peer omitting its version
// keeps working.
export function vibeTooOld(version) {
  const have = parseVersion(version)
  if (!have) return false
  const need = parseVersion(MIN_VIBE_VERSION)
  for (let i = 0; i < 3; i++) {
    if (have[i] > need[i]) return false
    if (have[i] < need[i]) return true
  }
  return false
}

export function oldVibeError(version = "", file = "", how = "run `uv tool upgrade mistral-vibe` or sign in to Mistral Vibe again in magpie") {
  const which = `${version ? `vibe-acp ${version}` : "this vibe-acp"}${file ? ` (${file})` : ""}`
  return `${which} is older than ${MIN_VIBE_VERSION} (needed for Mistral's model catalog): ${how}`
}

// dataDir is the plugin's own folder: the vibe-acp it installed and the
// VIBE_HOME its vibe-acp runs with (never the user's ~/.vibe).
export function dataDir(env = process.env, home = os.homedir(), platform = process.platform) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local")
    return path.win32.join(local, "magpie-mistral-vibe")
  }
  const data = env.XDG_DATA_HOME && path.posix.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.posix.join(home, ".local", "share")
  return path.posix.join(data, "magpie-mistral-vibe")
}

export function exeName(platform = process.platform) {
  return platform === "win32" ? "vibe-acp.exe" : "vibe-acp"
}

// ownVibeAcpPath is the copy install.mjs puts in the plugin's folder.
export function ownVibeAcpPath(env = process.env, home = os.homedir(), platform = process.platform) {
  const join = platform === "win32" ? path.win32.join : path.posix.join
  return join(dataDir(env, home, platform), `vibe-${VIBE_VERSION}`, exeName(platform))
}

function runnable(file) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return false
    if (process.platform === "win32") return true
    fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

// vibeAcpCandidates lists every runnable vibe-acp in search order:
// VIBE_ACP_PATH alone when set, else every copy on PATH and ~/.local/bin,
// then the plugin's own copy.
export function vibeAcpCandidates(env = process.env, home = os.homedir(), platform = process.platform) {
  const given = (env.VIBE_ACP_PATH || "").trim()
  if (given) {
    const ok = runnable(given) || (/\.m?js$/.test(given) && fs.existsSync(given))
    return { explicit: true, given, paths: ok ? [given] : [] }
  }
  const name = exeName(platform)
  const sep = platform === "win32" ? ";" : ":"
  const dirs = (env.PATH || env.Path || "").split(sep).filter(Boolean)
  dirs.push(path.join(home, ".local", "bin"))
  const seen = new Set()
  const paths = []
  const add = (file) => {
    const key = platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file)
    if (seen.has(key) || !runnable(file)) return
    seen.add(key)
    paths.push(file)
  }
  for (const dir of dirs) add(path.join(dir, name))
  add(ownVibeAcpPath(env, home, platform))
  return { explicit: false, given: "", paths }
}

// findVibeAcp is the first runnable vibe-acp: VIBE_ACP_PATH, then one on PATH
// (uv tool install mistral-vibe puts it in ~/.local/bin), then the plugin's
// own copy. null when there is none.
export function findVibeAcp(env = process.env, home = os.homedir(), platform = process.platform) {
  return vibeAcpCandidates(env, home, platform).paths[0] ?? null
}

// command is how a vibe-acp path is started: a script (the tests' stub)
// runs under this runtime.
export function command(file) {
  return /\.m?js$/.test(file) ? { file: process.execPath, args: [file] } : { file, args: [] }
}
