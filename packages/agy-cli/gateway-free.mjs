import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { stateDir } from "./account.mjs"

// Antigravity's desktop app keeps its gateway in ~/.gemini/config/config.json
// ({"gateway":{"enabled":true,"url":…}}), and agy reads the same file: an agy
// on ~/.gemini lists and serves the gateway's models, not the Google
// account's, and its /usage reads no Google quota at all ({"groups": []},
// agy 1.5.18: on a gateway it asks Google nothing). When magpie has wired
// the app to itself, that gateway is magpie (canlee886 on X, plugins#1591).
// A file that can't be read as JSON counts as on: the folder without the
// gateway is right either way.
export function appGatewayOn(home) {
  let text
  try {
    text = fs.readFileSync(path.join(home, ".gemini", "config", "config.json"), "utf8")
  } catch {
    return false
  }
  try {
    const gateway = JSON.parse(text)?.gateway
    return gateway?.enabled === true
  } catch {
    return true
  }
}

// gatewayFreeDir is agy's own ~/.gemini without the app's gateway, for an agy
// that has to stay on its own folder (its Google sign-in is in a file there,
// antigravity-cli/antigravity-oauth-token, where no keyring is; or
// AGY_BRIDGE_GEMINI_DIR=default) while the app's gateway is on. agy takes it
// as --gemini-dir (acp) or --gemini_dir (agy -p): every entry of ~/.gemini is
// linked into it, so agy reads and renews that sign-in where it is, and its
// config folder is the user's with one file different: config.json without
// the app's gateway and the models it lists. null when it can't be made.
export function gatewayFreeDir(home, env = process.env, platform = process.platform) {
  const src = path.join(home, ".gemini")
  const base = env.XDG_STATE_HOME || path.join(home, ".local", "state")
  const dir = path.join(stateDir(base), "agy-own")
  try {
    fs.mkdirSync(path.join(dir, "config"), { recursive: true, mode: 0o700 })
    linkAll(src, dir, new Set(["config"]), platform)
    linkAll(path.join(src, "config"), path.join(dir, "config"), new Set(["config.json"]), platform)
    writeWithoutGateway(path.join(src, "config", "config.json"), path.join(dir, "config", "config.json"))
  } catch {
    return null
  }
  return dir
}

function entries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

// linkAll links each entry of src (but those in skip) into dir, and takes
// out a link of dir's whose entry is gone. What agy made in dir itself is
// left as it is.
function linkAll(src, dir, skip, platform) {
  const wanted = new Set()
  for (const entry of entries(src)) {
    if (skip.has(entry.name)) continue
    wanted.add(entry.name)
    const target = path.join(src, entry.name)
    const at = path.join(dir, entry.name)
    let isDir = entry.isDirectory()
    if (entry.isSymbolicLink()) {
      try { isDir = fs.statSync(target).isDirectory() } catch { continue }
    }
    linkOne(target, at, isDir, platform)
  }
  for (const entry of entries(dir)) {
    if (skip.has(entry.name) || wanted.has(entry.name)) continue
    const at = path.join(dir, entry.name)
    if (linked(at)) try { fs.rmSync(at, { force: true }) } catch {}
  }
}

// linked: at is a link (a junction on Windows reads as one too)
function linked(at) {
  try {
    return fs.lstatSync(at).isSymbolicLink()
  } catch {
    return false
  }
}

function sameTarget(at, target) {
  try {
    return path.resolve(path.dirname(at), fs.readlinkSync(at)) === path.resolve(target)
  } catch {
    return false
  }
}

function linkOne(target, at, isDir, platform) {
  if (linked(at)) {
    if (sameTarget(at, target)) return
    fs.rmSync(at, { force: true })
  } else if (fs.existsSync(at)) {
    // agy's own in this folder: never thrown away
    return
  }
  if (platform === "win32") {
    // a junction needs no privilege; a file link does, so a file that
    // can't be linked is copied (the folders hold what agy writes)
    if (isDir) return fs.symlinkSync(target, at, "junction")
    try {
      fs.symlinkSync(target, at, "file")
    } catch {
      fs.copyFileSync(target, at)
    }
    return
  }
  fs.symlinkSync(target, at)
}

// writeWithoutGateway writes the user's config.json without "gateway" and
// "models" (the list the app takes from the gateway), through a temp file
// and a rename, so agy never reads half of it. One that can't be read as
// JSON gives an empty object.
function writeWithoutGateway(from, to) {
  let config = {}
  try {
    const read = JSON.parse(fs.readFileSync(from, "utf8"))
    if (read && typeof read === "object" && !Array.isArray(read)) config = read
  } catch {}
  delete config.gateway
  delete config.models
  const text = JSON.stringify(config, null, 2)
  try {
    if (fs.readFileSync(to, "utf8") === text) return
  } catch {}
  const tmp = `${to}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  fs.renameSync(tmp, to)
}

// A usage read (usage.mjs) starts agy's whole backend, and on the folder of
// the user's conversations that backend goes through every one of them on
// each start, cached or not: measured with agy 1.5.24 and 1,819
// conversations (1 GB), a signed-in `agy usage` took 1.0-2.0s of user and
// 2.5-4.8s of system CPU with agy's summaries cache whole, and 0.1-0.3s and
// 0.06-0.12s on a folder with none, the same quota read. tmr11235 (on X)
// has 4,162 conversations (6.35 GB) on a four-core server, read every ten
// minutes. The quota needs none of them.
//
// usageOnlyDir is a folder for agy's quota read alone, kept beside the
// bridge's own (one for each folder it stands for, source): agy's config
// folder and USAGE_ONLY_NAMES of its antigravity-cli folder linked from
// source, so agy has the same sign-in (the token file where no keyring is),
// settings (a proxy) and installation, and no conversation. A link agy
// replaced with a file of its own is linked again on the next read, and
// one whose source is gone is taken away. The token file is never copied:
// where it can't be linked (Windows without the privilege) there is no
// such folder, null, as when it can't be made, and the read runs on
// source as before. agy 1.5.30's unified sign-in and its flag
// (account.mjs tokenFiles) are linked beside it.
export const USAGE_ONLY_NAMES = ["antigravity-oauth-token", "antigravity-oauth-token-unified", "antigravity-oauth-token-unified-session",
  "settings.json", "installation_id", "jetski_state.pbtxt"]
const TOKEN_FILES = ["antigravity-oauth-token", "antigravity-oauth-token-unified"]

export function usageOnlyDir(source, env = process.env, platform = process.platform) {
  if (!source) return null
  const base = env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state")
  const id = createHash("sha256").update(path.resolve(source)).digest("hex").slice(0, 16)
  const dir = path.join(stateDir(base), "usage", id)
  try {
    fs.mkdirSync(path.join(dir, "antigravity-cli"), { recursive: true, mode: 0o700 })
    placeLink(path.join(source, "config"), path.join(dir, "config"), platform, false)
    for (const name of USAGE_ONLY_NAMES) {
      placeLink(path.join(source, "antigravity-cli", name), path.join(dir, "antigravity-cli", name), platform, !TOKEN_FILES.includes(name))
    }
  } catch {
    return null
  }
  return dir
}

// placeLink has at link to target (a copy, where a file can't be linked
// and copy allows it), whatever agy left there; at goes with target.
function placeLink(target, at, platform, copy) {
  let stat
  try {
    stat = fs.statSync(target)
  } catch {
    // a file agy wrote in the link's place goes too: a sign-in signed out
    // of in source isn't kept here
    let file = false
    try { file = !fs.statSync(at).isDirectory() } catch {}
    if (linked(at) || file) fs.rmSync(at, { force: true })
    return
  }
  if (linked(at) && sameTarget(at, target)) return
  if (linked(at) || fs.existsSync(at)) fs.rmSync(at, { recursive: true, force: true })
  if (stat.isDirectory()) return fs.symlinkSync(target, at, platform === "win32" ? "junction" : "dir")
  try {
    fs.symlinkSync(target, at, "file")
  } catch (error) {
    if (!copy || platform !== "win32") throw error
    fs.copyFileSync(target, at)
  }
}
