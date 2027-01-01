// How the plugin finds and runs ByteDance's own command line for Doubao,
// `doubao` (npm @bytedance/doubao-cli): where it is installed, the command
// line and environment a run gets, and its end. What is said here about the
// CLI was read in the text of its 2.41.1 package; it was never run.
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// The spawn every run of the CLI goes through; a test puts its own here.
export const childSpawn = { spawn: nodeSpawn, spawnSync: nodeSpawnSync }

// The desktop app's own folder on Windows also holds a Doubao.exe, and
// Windows doesn't tell doubao.exe from Doubao.exe: a PATH that names that
// folder must not start the app as if it were the CLI.
const DESKTOP = /[\\/]doubao(?:work)?[\\/]application[\\/]/i

// cliCandidates lists the places a `doubao` can be, best first: the ones on
// PATH, npm's, pnpm's, Bun's and Volta's usual folders for a global package
// (magpie started from the Dock or the Start menu may not have them on
// PATH), then the program the npm package unpacks, which needs no Node.
// dirs(folder) lists a folder's names, for the Node versions nvm keeps.
export function cliCandidates(env = process.env, home = os.homedir(), platform = process.platform, dirs = names) {
  const windows = platform === "win32"
  const P = windows ? path.win32 : path.posix
  const files = windows ? ["doubao.exe", "doubao.cmd", "doubao.bat"] : ["doubao"]
  const local = env.LOCALAPPDATA || P.join(home, "AppData", "Local")
  const roaming = env.APPDATA || P.join(home, "AppData", "Roaming")
  const folders = String((windows ? env.Path ?? env.PATH : env.PATH) ?? "")
    .split(windows ? ";" : ":")
    .map((d) => d.trim().replace(/^"|"$/g, ""))
  if (windows) folders.push(P.join(roaming, "npm"), env.PNPM_HOME, P.join(local, "pnpm"), P.join(home, ".bun", "bin"), P.join(local, "Volta", "bin"))
  else {
    const nvm = P.join(env.NVM_DIR || P.join(home, ".nvm"), "versions", "node")
    folders.push(
      P.join(home, ".local", "bin"), P.join(home, ".npm-global", "bin"), "/opt/homebrew/bin", "/usr/local/bin",
      env.PNPM_HOME, P.join(home, ...(platform === "darwin" ? ["Library", "pnpm"] : [".local", "share", "pnpm"])),
      P.join(home, ".bun", "bin"), P.join(home, ".volta", "bin"),
      // the newest Node first
      ...dirs(nvm).sort((a, b) => b.localeCompare(a, "en", { numeric: true })).map((v) => P.join(nvm, v, "bin")),
    )
  }
  const data = windows ? P.join(local, "doubao_cli")
    : platform === "darwin" ? P.join(home, "Library", "Application Support", "doubao_cli")
      : P.join(env.XDG_DATA_HOME && P.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : P.join(home, ".local", "share"), "doubao_cli")
  return [...new Set([
    // a relative PATH entry would name a file of whatever folder this runs in
    ...folders.filter((d) => d && P.isAbsolute(d)).flatMap((d) => files.map((f) => P.join(d, f))),
    P.join(data, "app", "current", windows ? "doubao.exe" : "doubao"),
  ])].filter((f) => !windows || !DESKTOP.test(f))
}

function names(dir) {
  try { return fs.readdirSync(dir) } catch { return [] }
}

function runnable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

// findCli is the `doubao` requests go through, "" when there is none.
// DOUBAO_WORK_CLI names it outright, as DOUBAO_WORK_APP names the desktop
// app; "off" is as if there were none.
export function findCli(env = process.env, home = os.homedir(), platform = process.platform, exists = runnable, dirs = names) {
  const given = String(env.DOUBAO_WORK_CLI ?? "").trim()
  if (/^(?:off|0|false|no)$/i.test(given)) return ""
  if (given) return exists(given) ? given : ""
  return cliCandidates(env, home, platform, dirs).find((f) => exists(f)) ?? ""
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
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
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

// cliSpawnSpec is the program and arguments a run is started with. npm puts
// a doubao.cmd on Windows, which Node and Bun refuse to spawn directly
// (EINVAL, since the CVE-2024-27980 fix), so that one goes through cmd.exe.
export function cliSpawnSpec(file, args = [], platform = process.platform, env = process.env) {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(file)) return { file, args, options: {} }
  if (/[\0\r\n]/.test(file)) throw new Error("a Windows command path contains a line break or NUL")
  const doubleEscape = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file)
  const command = [path.win32.normalize(file).replace(cmdMeta, "^$1"), ...args.map((arg) => cmdArgument(arg, doubleEscape))].join(" ")
  return {
    file: env.ComSpec || env.COMSPEC || env.comspec || "cmd.exe",
    args: ["/d", "/v:off", "/s", "/c", `"${command}"`],
    options: { windowsVerbatimArguments: true, windowsHide: true },
  }
}

// cliEnv is the environment a run gets: the host's (its proxy among it),
// less the host's own MAGPIE_* settings. The CLI's folder is put on PATH
// when it isn't there, because the npm command is a Node script and the
// Node it was installed with is beside it. Its question whether to update
// (DOUBAO_CLI_NO_UPDATE_CHECK) has nobody to answer it here, and
// DOUBAO_CLI_ACP_LOGIN is another program's choice of how it signs in.
export function cliEnv(parent = process.env, file = "", platform = process.platform) {
  const windows = platform === "win32"
  const env = {}
  for (const [k, v] of Object.entries(parent ?? {})) {
    if (v === undefined || /^MAGPIE_/i.test(k) || /^DOUBAO_CLI_(?:ACP_LOGIN|NO_UPDATE_CHECK)$/i.test(k)) continue
    env[k] = v
  }
  env.DOUBAO_CLI_NO_UPDATE_CHECK = "1"
  const P = windows ? path.win32 : path.posix
  if (file && P.isAbsolute(file)) {
    const key = Object.keys(env).find((k) => (windows ? k.toUpperCase() : k) === "PATH") ?? "PATH"
    const sep = windows ? ";" : ":"
    const same = (d) => (windows ? d.replace(/^"|"$/g, "").replace(/[\\/]+$/, "").toLowerCase() : d)
    const list = String(env[key] ?? "").split(sep).filter(Boolean)
    const dir = P.dirname(file)
    if (!list.some((d) => same(d) === same(dir))) env[key] = [dir, ...list].join(sep)
  }
  return env
}

// running are the runs not ended yet, and folders theirs. Both go with the
// plugin's host.
const running = new Set()
const folders = new Set()
process.once("exit", () => {
  for (const child of running) killTree(child)
  for (const dir of folders) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }
})

// startCli runs `doubao` with args, in a process group of its own on Unix,
// so its end reaches the program the npm command starts in turn.
export function startCli(file, args, { cwd, env = process.env, stdin = "ignore" } = {}) {
  const spec = cliSpawnSpec(file, args)
  const child = childSpawn.spawn(spec.file, spec.args, {
    cwd,
    env: cliEnv(env, file),
    stdio: [stdin, "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
    ...spec.options,
  })
  running.add(child)
  child.once("exit", () => {
    // whatever it left in its group goes with it
    if (process.platform !== "win32") signalGroup(child, "SIGKILL")
    running.delete(child)
  })
  child.once("error", () => { if (!child.pid) running.delete(child) })
  return child
}

const over = (child) => !child?.pid || child.exitCode !== null || child.signalCode !== null

function signalGroup(child, signal) {
  if (!child?.pid) return
  try { process.kill(-child.pid, signal) } catch {}
}

// killTree ends a run and everything it started, at once.
export function killTree(child) {
  if (over(child)) return
  if (process.platform === "win32") {
    try { childSpawn.spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true, timeout: 10_000 }) } catch {}
    return
  }
  signalGroup(child, "SIGKILL")
  try { child.kill("SIGKILL") } catch {}
}

// endCli ends a run: asked first (the end of its input, and SIGTERM where
// there is one), killed when it is still there after grace.
export async function endCli(child, grace = 2000) {
  if (over(child)) return
  const gone = new Promise((resolve) => child.once("exit", resolve))
  const windows = process.platform === "win32"
  try { child.stdin?.end() } catch {}
  if (!windows) signalGroup(child, "SIGTERM")
  if (!windows || child.stdin) await Promise.race([gone, pause(grace)])
  killTree(child)
  if (!over(child)) await Promise.race([gone, pause(5000)])
}

// pause keeps no process up.
export const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.() })

// Each run works in a new, empty folder of its own in the system's temp
// folder: never the user's project, and nothing of the host's to read. The
// CLI may tell ByteDance its path, so the name says no more than whose it is.
export const WORK = "doubao-work-cli-"

export function workDir(tmp = os.tmpdir()) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, WORK)))
  folders.add(dir)
  return dir
}

// dropDir deletes a run's folder. Windows keeps one a program that has just
// ended was in for a moment, so it is tried a few times; one left all the
// same goes with sweep.
export async function dropDir(dir, tries = 8) {
  for (let n = 1; dir; n++) {
    try {
      await fs.promises.rm(dir, { recursive: true, force: true })
      folders.delete(dir)
      return
    } catch {
      if (n >= tries) return
      await pause(50 * n)
    }
  }
}

// sweep deletes the folders a host that was killed left: ours by name, and
// not touched for an hour, longer than any run lasts.
export async function sweep(tmp = os.tmpdir(), now = Date.now()) {
  for (const name of await fs.promises.readdir(tmp).catch(() => [])) {
    if (!name.startsWith(WORK) || !/^[A-Za-z0-9]{6}$/.test(name.slice(WORK.length))) continue
    const dir = path.join(tmp, name)
    try {
      const st = await fs.promises.lstat(dir)
      if (st.isDirectory() && now - st.mtimeMs > 3_600_000) await fs.promises.rm(dir, { recursive: true, force: true })
    } catch {}
  }
}
