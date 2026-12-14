import { AsyncLocalStorage } from "node:async_hooks"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// More than one Google account. agy keeps one sign-in where it looks for
// it: the system keyring (one entry, "gemini"/"antigravity"), or, where it
// uses none, the file .gemini/antigravity-cli/antigravity-oauth-token under
// its home folder. So the first account is agy's own, as it always was,
// and every other account gets a home folder of its own: its agy runs
// (sign-in, models, usage, requests) are started with HOME (USERPROFILE on
// Windows) there, and with SSH_CONNECTION set, which agy reads as "a
// session over SSH" and so keeps the sign-in in that file rather than in
// the keyring every account would share. agy 1.5 does so on macOS, Windows
// and Linux (WSL and no-D-Bus Linux use the file already).
//
// The account's home is in its saved sign-in (metadata.agyHome, a folder
// name under accountsDir), and the work done for it runs in accountScope,
// which childEnv (platform.mjs) and the stored sign-in's read (signin.mjs)
// follow.

export const accountScope = new AsyncLocalStorage()

const HOME_ID = /^[a-z0-9]{8,32}$/

// The plugin's state folder under XDG_STATE_HOME (~/.local/state). agy puts
// the account's home (accounts/<id>), bridge home (agy-home) and gateway-free
// home (agy-own) under it in the system instructions it sends Google, so the
// name says nothing of magpie: before 0.1.258 it was OLD_STATE_DIR. The old
// folder is moved to the new name on the first stateDir call of a process,
// before any turn has a path in it; one that can't be moved (Windows, while
// an agy left from an older plugin still holds a file open in it) is used
// where it is and moved by a later start.
export const STATE_DIR = "agy-bridge"
export const OLD_STATE_DIR = "magpie-agy-bridge"
const stateDirs = new Map()

export function stateDir(base) {
  const dir = path.join(base, STATE_DIR)
  if (stateDirs.has(dir)) return stateDirs.get(dir)
  const old = path.join(base, OLD_STATE_DIR)
  let at = dir
  if (!fs.existsSync(dir) && fs.existsSync(old)) {
    try {
      fs.renameSync(old, dir)
    } catch {
      if (!fs.existsSync(dir)) at = old
    }
  }
  // the answer holds for the process either way: a folder moved while a
  // turn has paths in it would lose the turn
  stateDirs.set(dir, at)
  return at
}

// accountsDir is where the other accounts' homes are kept.
export function accountsDir(env = process.env) {
  const base = env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state")
  return path.join(stateDir(base), "accounts")
}

// homeOf is the folder of the account home id names, or null when id
// isn't one (never a path out of accountsDir).
export function homeOf(id, env = process.env) {
  return typeof id === "string" && HOME_ID.test(id) ? path.join(accountsDir(env), id) : null
}

// homeIdOfAuth is the home a saved sign-in names, "" for agy's own.
export function homeIdOfAuth(auth) {
  const id = auth?.metadata?.agyHome
  return typeof id === "string" && HOME_ID.test(id) ? id : ""
}

// currentHome is the home of the account the current work is for, null
// for agy's own.
export function currentHome() {
  return accountScope.getStore()?.home ?? null
}

// inAccount runs fn for the account at home (null: agy's own).
export function inAccount(home, fn) {
  return accountScope.run({ home: home || null }, fn)
}

export function tokenFile(home) {
  return path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
}

// toolHomes are the folders tool managers keep their tools in, where the
// user's own runs find them (plugins#2164). An account's agy runs with
// HOME in the account's home, and so does every program it starts. A
// shim of a manager that finds its folders from HOME (mise, asdf, volta,
// rustup, pyenv, rbenv, nodenv), agy itself or a tool agy runs, would
// look there, find no tools, and fail: "mise ERROR agy is not a valid
// shim". Each folder parent doesn't name already is named here, as the
// manager would find it from the real home or the XDG folder parent
// names. On Windows mise keeps its tools under LOCALAPPDATA and its cache
// under TEMP, neither of which an account changes, and volta, asdf and
// the *env managers have no Windows build that reads HOME.
export function toolHomes(parent = process.env, platform = process.platform) {
  const win = platform === "win32"
  const p = win ? path.win32 : path.posix
  const named = (name) => {
    const key = Object.keys(parent).find((k) => (win ? k.toUpperCase() === name : k === name))
    const value = key == null ? "" : parent[key]
    return typeof value === "string" ? value : ""
  }
  const home = named(win ? "USERPROFILE" : "HOME") || os.homedir()
  const xdg = (name, ...dflt) => named(name) || p.join(home, ...dflt)
  const out = {
    MISE_CONFIG_DIR: p.join(xdg("XDG_CONFIG_HOME", ".config"), "mise"),
    MISE_STATE_DIR: p.join(xdg("XDG_STATE_HOME", ".local", "state"), "mise"),
    RUSTUP_HOME: p.join(home, ".rustup"),
    CARGO_HOME: p.join(home, ".cargo"),
  }
  if (!win) Object.assign(out, {
    MISE_DATA_DIR: p.join(xdg("XDG_DATA_HOME", ".local", "share"), "mise"),
    MISE_CACHE_DIR: p.join(platform === "darwin" ? xdg("XDG_CACHE_HOME", "Library", "Caches") : xdg("XDG_CACHE_HOME", ".cache"), "mise"),
    // what mise expands ~/ to in its settings (age.key_file and the like)
    MISE_TILDE_HOME: home,
    ASDF_DATA_DIR: p.join(home, ".asdf"),
    ASDF_CONFIG_FILE: p.join(home, ".asdfrc"),
    VOLTA_HOME: p.join(home, ".volta"),
    PYENV_ROOT: p.join(home, ".pyenv"),
    RBENV_ROOT: p.join(home, ".rbenv"),
    NODENV_ROOT: p.join(home, ".nodenv"),
  })
  for (const name of Object.keys(out)) if (named(name)) delete out[name]
  return out
}

// accountEnv is what an agy for the account at home is started with:
// parent is the environment it would have otherwise (toolHomes).
export function accountEnv(home, platform = process.platform, parent = process.env) {
  return {
    ...toolHomes(parent, platform),
    HOME: home,
    ...(platform === "win32" ? { USERPROFILE: home } : {}),
    // agy keeps its sign-in in tokenFile(home), not the keyring
    SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
  }
}

// newHome makes a home for an account being added: { id, home }.
export function newHome(env = process.env) {
  const id = randomBytes(8).toString("hex")
  const home = homeOf(id, env)
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  return { id, home }
}

export function dropHome(home) {
  if (!home) return
  try { fs.rmSync(home, { recursive: true, force: true }) } catch {}
}
