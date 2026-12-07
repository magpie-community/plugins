// Where the plugin keeps its files: the magpie config folder by default, so a
// plugin update (which replaces the package folder) never loses the user's
// tunnels, ports and shares.
import { homedir } from "node:os"
import { join, dirname, resolve } from "node:path"
import { mkdir, readFile, writeFile, rename, unlink, chmod, stat, readdir } from "node:fs/promises"

export function homeDir(env = process.env) {
  return env.HOME || env.USERPROFILE || homedir()
}

export function xdgConfigHome(env = process.env) {
  if (env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim()) return env.XDG_CONFIG_HOME.trim()
  return join(homeDir(env), ".config")
}

// magpie hands a plugin its config folder as input.directory. A run outside
// magpie (tests, `node service.mjs`) falls back to the same place.
export function resolveDataDir(inputDirectory, env = process.env) {
  const forced = env.CLOUDFLARE_TUNNEL_DIR
  if (forced && forced.trim()) return resolve(expandHome(forced.trim(), env))
  if (inputDirectory && String(inputDirectory).trim()) return join(inputDirectory, "cloudflare-tunnel")
  return join(xdgConfigHome(env), "magpie", "cloudflare-tunnel")
}

// ~/.cloudflared holds cert.pem and one credentials JSON per named tunnel.
// TUNNEL_ORIGIN_CERT moves cert.pem, and its folder is the one cloudflared
// reads credentials from by default.
export function resolveCloudflaredDir(env = process.env) {
  if (env.CLOUDFLARED_DIR && env.CLOUDFLARED_DIR.trim()) return resolve(expandHome(env.CLOUDFLARED_DIR.trim(), env))
  const cert = env.TUNNEL_ORIGIN_CERT
  if (cert && cert.trim()) return dirname(resolve(expandHome(cert.trim(), env)))
  return join(homeDir(env), ".cloudflared")
}

export function resolveOriginCert(env = process.env) {
  const cert = env.TUNNEL_ORIGIN_CERT
  if (cert && cert.trim()) return resolve(expandHome(cert.trim(), env))
  return join(resolveCloudflaredDir(env), "cert.pem")
}

export function expandHome(p, env = process.env) {
  if (typeof p !== "string") return p
  if (p === "~") return homeDir(env)
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homeDir(env), p.slice(2))
  return p
}

export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
}

export async function readText(file, fallback = null) {
  try {
    return await readFile(file, "utf8")
  } catch {
    return fallback
  }
}

export async function readJson(file, fallback = null) {
  const text = await readText(file, null)
  if (text === null) return fallback
  return JSON.parse(text)
}

// A state file is replaced whole, so a reader never sees half of it: the new
// bytes go to a sibling, then rename puts them in place.
export async function writeTextAtomic(file, text, mode = 0o600) {
  await ensureDir(dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`
  await writeFile(tmp, text, { encoding: "utf8", mode })
  try {
    await chmod(tmp, mode)
  } catch {}
  try {
    await rename(tmp, file)
  } catch (e) {
    await unlink(tmp).catch(() => {})
    throw e
  }
}

export async function writeJsonAtomic(file, value, mode = 0o600) {
  await writeTextAtomic(file, JSON.stringify(value, null, 2) + "\n", mode)
}

export async function removeFile(file) {
  try {
    await unlink(file)
    return true
  } catch {
    return false
  }
}

export async function fileExists(file) {
  try {
    const st = await stat(file)
    return st.isFile()
  } catch {
    return false
  }
}

export async function dirExists(dir) {
  try {
    return (await stat(dir)).isDirectory()
  } catch {
    return false
  }
}

export async function listFiles(dir) {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

export function isPidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0)
    return true
  } catch (e) {
    // EPERM: the process exists but belongs to someone else.
    return e?.code === "EPERM"
  }
}
