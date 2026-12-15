// gateway.js — find magpie's gateway and read its catalog.
//
// magpie serves a local gateway at 127.0.0.1:3425, or on the `port` in
// ~/.config/magpie/settings.json ($XDG_CONFIG_HOME/magpie). GET /api/hello
// answers {"name":"magpie"} when it is magpie, and GET /v1/models lists
// what the user has turned on. Both read from magpie's own docs
// (docs/integrating.md), and neither writes magpie's files.

import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

export const DEFAULT_GATEWAY = 3425

/** magpie's config folder, as magpie itself resolves it. */
export function magpieConfigDir(env = process.env, home = homedir()) {
  const xdg = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim()
  return path.join(xdg || path.join(home, ".config"), "magpie")
}

/**
 * The gateway's base URL (`http://127.0.0.1:<port>`) and the port. The
 * user's own override wins, then settings.json's `port`, then 3425.
 */
export function gatewayOf(override, env = process.env, home = homedir()) {
  if (typeof override === "string" && override.trim()) {
    const url = override.trim().replace(/\/+$/, "")
    return { baseURL: url, port: portOf(url) }
  }
  const file = path.join(magpieConfigDir(env, home), "settings.json")
  let port = DEFAULT_GATEWAY
  if (existsSync(file)) {
    try {
      const s = JSON.parse(readFileSync(file, "utf8"))
      const p = Number(s?.port)
      if (Number.isInteger(p) && p > 0 && p < 65536) port = p
    } catch {
      // An unreadable settings.json is no reason to fail: the default port
      // is what magpie listens on until the user changes it.
    }
  }
  return { baseURL: `http://127.0.0.1:${port}`, port }
}

function portOf(url) {
  try {
    const u = new URL(url)
    return Number(u.port) || (u.protocol === "https:" ? 443 : 80)
  } catch {
    return 0
  }
}

/**
 * The gateway's root, from either address a caller may hold: the root itself
 * ("http://127.0.0.1:3425", what gatewayOf answers) or the OpenAI base magpie
 * writes into an agent's config ("…:3425/v1", what the bridge file carries).
 * Without this, a bridge's address would ask for /v1/api/hello and /v1/v1/models.
 */
export function apiRoot(baseURL) {
  return String(baseURL ?? "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "")
}

/** Whether something at this address says it is magpie. */
export async function hello(baseURL, opts = {}) {
  const signal = opts.signal ?? AbortSignal.timeout(4000)
  const res = await fetch(`${apiRoot(baseURL)}/api/hello`, { signal })
  if (!res.ok) throw new Error(`magpie's gateway answered ${res.status} at ${apiRoot(baseURL)}`)
  const body = await res.json().catch(() => ({}))
  if (body?.name !== "magpie") throw new Error(`nothing that says it is magpie answered at ${baseURL}`)
  return { version: String(body.version ?? "") }
}

/** The models the user has turned on in magpie, from GET /v1/models. */
export async function fetchCatalog(baseURL, opts = {}) {
  const signal = opts.signal ?? AbortSignal.timeout(15000)
  const res = await fetch(`${apiRoot(baseURL)}/v1/models`, {
    signal,
    headers: { authorization: `Bearer ${opts.apiKey ?? "magpie-uos-ai"}`, "user-agent": "uos-ai/0.4.0" },
  })
  if (!res.ok) throw new Error(`GET /v1/models answered ${res.status}`)
  const body = await res.json().catch(() => ({}))
  const data = Array.isArray(body?.data) ? body.data : []
  // magpie lists a routing group as `auto/<model>` beside the plain
  // `<provider>/<model>` entries the group was made from (docs: "the groups
  // magpie finds (a model two providers serve, auto/<model>)"). UOS AI draws
  // one row per model with its name, so both would show as two identical
  // entries that route differently. Keep the plain one; a group with no
  // plain twin stays, since it is the only way to reach that model.
  const plain = new Set(data.map((m) => String(m?.id ?? "")))
  return data.filter((m) => {
    const id = String(m?.id ?? "")
    if (!id) return false
    const slash = id.indexOf("/")
    if (slash < 0) return true
    if (id.slice(0, slash) !== "auto") return true
    const rest = id.slice(slash + 1)
    // keep the group when no provider lists the same model on its own
    for (const other of plain) {
      if (other === id) continue
      const s = other.indexOf("/")
      if (s > 0 && other.slice(0, s) !== "auto" && other.slice(s + 1) === rest) return false
    }
    return true
  })
}
