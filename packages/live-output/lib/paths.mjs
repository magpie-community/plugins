// Where things are on this computer: the plugin's own folder (settings it may
// keep), and the running OpenCode service the plugin reads its live output
// from.
//
// OpenCode keeps one background service per channel, and its client writes
// where it listens and the password to it to
//   <state>/opencode/service.json      {"id","version","url","pid","password"}
// (XDG_STATE_HOME, else ~/.local/state). An older client wrote only
//   <config>/opencode/service.json     {"password"}
// and listened on 127.0.0.1:49374. Both are read; an environment override
// wins, which is also how the tests point the plugin at a fake service.
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { readFile } from "node:fs/promises"

export function homeDir(env = process.env) {
  return env.HOME || env.USERPROFILE || homedir()
}

export function xdgConfigHome(env = process.env) {
  if (env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim()) return env.XDG_CONFIG_HOME.trim()
  return join(homeDir(env), ".config")
}

export function xdgStateHome(env = process.env) {
  if (env.XDG_STATE_HOME && env.XDG_STATE_HOME.trim()) return env.XDG_STATE_HOME.trim()
  return join(homeDir(env), ".local", "state")
}

// The default port an older OpenCode client listened on.
export const LEGACY_URL = "http://127.0.0.1:49374"

// magpie hands a plugin its config folder as input.directory. A run outside
// magpie (tests, `bun server.mjs`) falls back to the same place.
export function resolveDataDir(inputDirectory, env = process.env) {
  const forced = env.LIVE_OUTPUT_DIR
  if (forced && forced.trim()) return resolve(forced.trim())
  if (inputDirectory && String(inputDirectory).trim()) return join(inputDirectory, "live-output")
  return join(xdgConfigHome(env), "magpie", "live-output")
}

// Every service file worth looking at, best first. A file that doesn't exist
// or isn't JSON is skipped by the reader.
export function serviceFiles(env = process.env) {
  const out = []
  if (env.OPENCODE_SERVICE_FILE && env.OPENCODE_SERVICE_FILE.trim()) out.push(env.OPENCODE_SERVICE_FILE.trim())
  out.push(join(xdgStateHome(env), "opencode", "service.json"))
  out.push(join(xdgConfigHome(env), "opencode", "service.json"))
  return out
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"))
  } catch {
    return null
  }
}

// {url, password, pid, version, source} for the OpenCode service this
// computer runs, or null when no file names one. url and password come from
// the environment when it sets them, so a caller can point the plugin
// somewhere else entirely.
export async function findService(env = process.env) {
  const password = env.OPENCODE_PASSWORD && env.OPENCODE_PASSWORD.trim() ? env.OPENCODE_PASSWORD.trim() : ""
  const url = env.OPENCODE_URL && env.OPENCODE_URL.trim() ? env.OPENCODE_URL.trim().replace(/\/+$/, "") : ""
  if (url && password) return { url, password, pid: 0, version: "", source: "env" }

  for (const file of serviceFiles(env)) {
    const raw = await readJson(file)
    if (!raw || typeof raw !== "object") continue
    const pw = typeof raw.password === "string" ? raw.password : ""
    if (!pw) continue
    const u = typeof raw.url === "string" && /^https?:\/\//.test(raw.url) ? raw.url.replace(/\/+$/, "") : LEGACY_URL
    return {
      url: url || u,
      password: password || pw,
      pid: Number.isInteger(raw.pid) ? raw.pid : 0,
      version: typeof raw.version === "string" ? raw.version : "",
      source: file
    }
  }
  if (url && password) return { url, password, pid: 0, version: "", source: "env" }
  return null
}
