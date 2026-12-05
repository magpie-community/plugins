// Where the plugin keeps its own files, and which vibe-acp it runs.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const VIBE_VERSION = "3.2.0"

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

// findVibeAcp is the vibe-acp to run: VIBE_ACP_PATH, then one on PATH (uv
// tool install mistral-vibe puts it in ~/.local/bin), then the plugin's own
// copy. null when there is none.
export function findVibeAcp(env = process.env, home = os.homedir(), platform = process.platform) {
  const given = (env.VIBE_ACP_PATH || "").trim()
  if (given) return runnable(given) || /\.m?js$/.test(given) && fs.existsSync(given) ? given : null
  const name = exeName(platform)
  const sep = platform === "win32" ? ";" : ":"
  const dirs = (env.PATH || env.Path || "").split(sep).filter(Boolean)
  dirs.push(path.join(home, ".local", "bin"))
  for (const dir of dirs) {
    const file = path.join(dir, name)
    if (runnable(file)) return file
  }
  const own = ownVibeAcpPath(env, home, platform)
  return runnable(own) ? own : null
}

// command is how a vibe-acp path is started: a script (the tests' stub)
// runs under this runtime.
export function command(file) {
  return /\.m?js$/.test(file) ? { file: process.execPath, args: [file] } : { file, args: [] }
}
