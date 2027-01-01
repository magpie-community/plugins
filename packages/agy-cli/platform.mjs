import { spawn as nodeSpawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { accountEnv, currentHome } from "./account.mjs"
import { processExists } from "./proc.mjs"

// The spawn every child of this plugin goes through. A test replaces it to
// watch the calls the plugin makes; production keeps Node's (plugins#2747:
// replacing childProcess.spawn never reached the plugin, so it spawned for
// real).
export const childSpawn = { spawn: nodeSpawn }

export function agyCandidates(env, home, platform = process.platform) {
  const windows = platform === "win32"
  const paths = windows ? path.win32 : path.posix
  const names = windows ? ["agy.exe", "agy.cmd", "agy.bat"] : ["agy"]
  const searchPath = env.PATH || (windows ? env.Path : "") || ""
  const candidates = env.AGY_PATH ? [env.AGY_PATH] : []
  for (const directory of searchPath.split(windows ? ";" : ":")) {
    if (directory) candidates.push(...names.map(name => paths.join(directory.replace(/^"|"$/g, ""), name)))
  }
  const directories = windows ? [
    paths.join(env.LOCALAPPDATA || paths.join(home, "AppData", "Local"), "agy", "bin"),
    paths.join(env.LOCALAPPDATA || paths.join(home, "AppData", "Local"), "Programs", "Antigravity", "bin"),
    paths.join(home, ".local", "bin"),
    paths.join(home, ".gemini", "bin"),
  ] : [paths.join(home, ".local", "bin"), paths.join(home, ".gemini", "bin"), "/usr/local/bin", "/opt/homebrew/bin"]
  for (const directory of directories) candidates.push(...names.map(name => paths.join(directory, name)))
  // the copy the plugin installed itself (install.mjs), last: an agy the
  // user installed wins
  candidates.push(ownAgyPath(env, home, platform))
  return candidates
}

// Where the plugin installs agy when the machine has none (install.mjs):
// a folder of its own under the user's data folder, never one an agy the
// user installed is in, so it never writes over theirs. In magpie's Docker
// image XDG_DATA_HOME is /config/data, on the volume, so it outlives the
// container.
export function ownAgyPath(env, home, platform = process.platform) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || path.win32.join(home, "AppData", "Local")
    return path.win32.join(local, "magpie-agy-cli", "agy.exe")
  }
  const data = env.XDG_DATA_HOME && path.posix.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.posix.join(home, ".local", "share")
  return path.posix.join(data, "magpie-agy-cli", "agy")
}

// The cmd.exe escaping algorithm is adapted from node-cross-spawn:
// https://github.com/moxystudio/node-cross-spawn/blob/master/lib/util/escape.js
// Copyright (c) 2018 Made With MOXY Lda
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
const cmdMeta = /([()\][%!^"`<>&|;, *?])/g

function cmdArgument(value, doubleEscape) {
  let argument = String(value)
  if (/[\0\r\n]/.test(argument)) throw new Error("a Windows command argument contains a line break or NUL")
  argument = argument.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"')
  argument = argument.replace(/(?=(\\+?)?)\1$/, "$1$1")
  argument = `"${argument}"`.replace(cmdMeta, "^$1")
  // npm's cmd-shim adds a second cmd expansion pass when forwarding %*.
  return doubleEscape ? argument.replace(cmdMeta, "^$1") : argument
}

export function agySpawnSpec(file, args, platform = process.platform, env = process.env) {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(file)) return { file, args, options: {} }
  if (/[\0\r\n]/.test(file)) throw new Error("a Windows command path contains a line break or NUL")
  const doubleEscape = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file)
  const command = [path.win32.normalize(file).replace(cmdMeta, "^$1"), ...args.map(arg => cmdArgument(arg, doubleEscape))].join(" ")
  return {
    file: env.ComSpec || env.COMSPEC || env.comspec || "cmd.exe",
    args: ["/d", "/v:off", "/s", "/c", `"${command}"`],
    options: { windowsVerbatimArguments: true, windowsHide: true },
  }
}

// The environment an agy child runs with. A value the user set for
// AGY_CLI_DISABLE_AUTO_UPDATE (in the parent's environment or the caller's)
// is kept as written. Only when nobody set it do the plugin's children run
// with auto-update off, so a pool of ACP processes doesn't update the binary
// under each other; the user's own `agy` runs keep updating. The host's own
// MAGPIE_* settings stay with the host: neither agy nor the bridge's hook
// and MCP server read them. Work for an account with a home of its own
// (account.mjs) runs agy in that home.
export function childEnv(parent = process.env, extra = {}, platform = process.platform) {
  const env = {}
  const names = new Map()
  const home = currentHome()
  const ownParent = Object.fromEntries(Object.entries(parent || {}).filter(([k]) => !/^MAGPIE_/i.test(k)))
  for (const source of [ownParent, extra, home ? accountEnv(home, platform, { ...ownParent, ...extra }) : null]) {
    for (const [key, value] of Object.entries(source || {})) {
      if (value === undefined) continue
      // Windows treats env names case-insensitively; keep the caller's PATH.
      const name = platform === "win32" ? key.toUpperCase() : key
      if (names.has(name)) delete env[names.get(name)]
      names.set(name, key)
      env[key] = value
    }
  }
  if (![...names.keys()].some(name => name.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE")) {
    env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"
  }
  // As in agy-tui (#2761), let the client compact against the native
  // window instead of agy's smaller server-default threshold. A percentage
  // follows the selected model's window; keep every explicit value, even
  // an empty string (which opts back into the server default).
  if (![...names.keys()].some(name => name.toUpperCase() === "AGY_CLI_AUTO_COMPACT_OVERRIDE")) {
    env.AGY_CLI_AUTO_COMPACT_OVERRIDE = "100%"
  }
  return env
}

// PyInstaller onefile builds (agy.exe on Windows, agy on Linux) extract ~150 MB
// into a _MEI* folder under TEMP/TMP/TMPDIR on every launch and leave it behind
// whenever the process is killed instead of exiting cleanly (plugins#2821).
// Give each spawned child its own per-process temp folder under agy-rt-tmp/,
// delete it with transient-lock retries on close/exit, and sweep folders left
// by dead hosts on startup. Names carry no product word (plugins#2500).
export const MEI_TEMP_ROOT_NAME = "agy-rt-tmp"
export const MEI_DIR_PREFIX = "p-"
const TRANSIENT_RM_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"])
const activeMeiDirs = new Set()
let meiSwept = false
let meiExitRegistered = false

export function meiTempRoot(base = os.tmpdir()) {
  return path.join(base, MEI_TEMP_ROOT_NAME)
}

// ownFolder says whether dir is a real folder of this user's that nobody
// else can write. Linux shares /tmp between its users, and a folder there
// with a name that can be known ahead may be somebody else's: whoever owns
// it can swap what agy runs from it. Windows' temp folder is the user's.
export function ownFolder(dir) {
  let stat
  try {
    stat = fs.lstatSync(dir)
  } catch {
    return false
  }
  if (!stat.isDirectory()) return false
  if (process.platform === "win32") return true
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return false
  return (stat.mode & 0o022) === 0
}

// The folder this user's agys unpack in: agy-rt-tmp, or one with the
// user's number when that is another user's. null when neither is ours,
// and agy then makes its own in the temp folder.
function ownMeiRoot(base) {
  const root = meiTempRoot(base)
  const mine = typeof process.getuid === "function" ? [`${root}-${process.getuid()}`] : []
  for (const dir of [root, ...mine]) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    } catch {}
    if (ownFolder(dir)) return dir
  }
  return null
}

function hasTempOverride(env) {
  if (!env) return false
  return Object.keys(env).some(key => /^(?:temp|tmp|tmpdir)$/i.test(key) && env[key] !== undefined)
}

export async function removeMeiDir(dir, { attempts = 6, baseDelayMs = 50, rm = fs.promises.rm } = {}) {
  if (!dir) return
  activeMeiDirs.delete(dir)
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt + 1 >= attempts || !TRANSIENT_RM_CODES.has(error?.code)) return
      await new Promise(resolve => setTimeout(resolve, baseDelayMs * (attempt + 1)))
    }
  }
}

export async function removeMeiSubdirs(dir, { readdir = fs.promises.readdir, rm = fs.promises.rm } = {}) {
  if (!dir) return
  const entries = await readdir(dir).catch(() => [])
  for (const name of entries) {
    if (!name.startsWith("_MEI")) continue
    await removeMeiDir(path.join(dir, name), { rm })
  }
}

export async function sweepStaleMeiDirs(root = meiTempRoot(), {
  currentPid = process.pid,
  exists = processExists,
  readdir = fs.promises.readdir,
  rm = fs.promises.rm,
} = {}) {
  const names = await readdir(root).catch(() => [])
  let removed = 0
  for (const name of names) {
    if (!name.startsWith(MEI_DIR_PREFIX)) continue
    const match = /^(\d+)-/.exec(name.slice(MEI_DIR_PREFIX.length))
    const pid = Number(match?.[1])
    if (!pid || pid === currentPid || exists(pid)) continue
    try {
      await rm(path.join(root, name), { recursive: true, force: true })
      removed++
    } catch {}
  }
  return removed
}

function registerMeiExitCleanup() {
  if (meiExitRegistered) return
  meiExitRegistered = true
  process.once("exit", () => {
    for (const dir of activeMeiDirs) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
    }
    activeMeiDirs.clear()
  })
}

export function allocateMeiDir(base = os.tmpdir()) {
  try {
    const root = ownMeiRoot(base)
    if (!root) return null
    if (!meiSwept) {
      meiSwept = true
      sweepStaleMeiDirs(root).catch(() => {})
    }
    const dir = fs.mkdtempSync(path.join(root, `${MEI_DIR_PREFIX}${process.pid}-`))
    activeMeiDirs.add(dir)
    registerMeiExitCleanup()
    return dir
  } catch {
    return null
  }
}

export function spawnAgy(file, args, options = {}) {
  const command = agySpawnSpec(file, args)
  const explicitTemp = hasTempOverride(options?.env)
  const meiDir = explicitTemp ? null : allocateMeiDir()
  const extraEnv = meiDir ? { TEMP: meiDir, TMP: meiDir, TMPDIR: meiDir, ...options?.env } : options?.env
  const env = childEnv(process.env, extraEnv)
  let child
  try {
    child = childSpawn.spawn(command.file, command.args, { ...options, ...command.options, windowsHide: true, env })
  } catch (error) {
    if (meiDir) removeMeiDir(meiDir).catch(() => {})
    throw error
  }
  if (meiDir) {
    if (typeof child?.once === "function") {
      let cleaned = false
      const cleanup = () => {
        if (cleaned) return
        cleaned = true
        removeMeiDir(meiDir).catch(() => {})
      }
      child.once("close", cleanup)
      child.once("error", cleanup)
    } else {
      removeMeiDir(meiDir).catch(() => {})
    }
  }
  return child
}

export function windowsMcpShim(executable, server) {
  const quote = value => {
    if (/["\0\r\n]/.test(value)) throw new Error("invalid Windows MCP shim path")
    return `"${value.replace(/%/g, "%%")}"`
  }
  return `@echo off\r\nsetlocal DisableDelayedExpansion\r\n${quote(executable)} ${quote(server)}\r\n`
}

// agy dials --ide-mcp-port by running `nc` from PATH. On Windows a console
// program started that way can be handed a console of its own, and nc.cmd
// always runs in cmd.exe, a console program: each dial then flashes a window
// and leaves a conhost.exe behind (#1047). A GUI-subsystem nc.exe never gets
// a console, whatever creation flags agy uses, and still talks over the
// stdio pipes agy hands it. Bun builds it from mcp-server.mjs on the user's
// own machine; nothing prebuilt ships. magpie runs plugins on a Bun it keeps
// as magpie-bun(.exe), so that name counts as Bun too. Another runtime (an
// opencode build, Node) gets null, and the caller falls back to nc.cmd.
export function windowsNcBuild(runtime, server, outfile, versions = process.versions) {
  if (!versions?.bun || !/^(?:magpie-)?bun(?:\.exe)?$/i.test(path.win32.basename(String(runtime || "")))) return null
  return { file: runtime, args: ["build", "--compile", "--windows-hide-console", server, "--outfile", outfile] }
}

// One taskkill run that ends each agy and everything it started (cmd.exe,
// nc); null when there is nothing to end.
export function windowsTreeKill(pids) {
  const live = [...new Set(pids)].filter(pid => Number.isInteger(pid) && pid > 0)
  if (!live.length) return null
  return { file: "taskkill", args: ["/T", "/F", ...live.flatMap(pid => ["/PID", String(pid)])] }
}
