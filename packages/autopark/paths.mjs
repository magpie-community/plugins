// 找 magpie 的配置目录和一个带 admin 权限的 gateway key。
// 跟 mail-watch 一样：从本包所在目录往上走，找到含 magpie 标记文件
// （usage.jsonl / providers.json / caller-keys.json）的目录就是配置目录，
// 便携安装和普通安装都能找到。测试时用 MAGPIE_CONFIG_DIR 覆盖。

import { existsSync, readFileSync } from "node:fs"
import { join, dirname, isAbsolute } from "node:path"
import { homedir } from "node:os"

const MARKERS = ["usage.jsonl", "providers.json", "caller-keys.json", "plugins.json"]

function anchorDir() {
  const here = import.meta.dir ?? import.meta.dirname
  if (!here) return null
  let dir = here
  for (let i = 0; i < 32; i++) {
    if (MARKERS.some((m) => existsSync(join(dir, m)))) return dir
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
  return null
}

export function configDir() {
  const testRoot = process.env.MAGPIE_CONFIG_DIR
  if (testRoot) return join(testRoot, "magpie")
  const anchored = anchorDir()
  const xdg = process.env.XDG_CONFIG_HOME
  return anchored ?? (xdg && isAbsolute(xdg) ? join(xdg, "magpie") : join(homedir(), ".config", "magpie"))
}

export function paths() {
  const dir = configDir()
  return {
    dir,
    usage: join(dir, "usage.jsonl"),
    providers: join(dir, "providers.json"),
    callerKeys: join(dir, "caller-keys.json"),
    gateway: join(dir, "gateway.json"),
    state: join(dir, "autopark-state.json"),
  }
}

// gateway 地址，从 gateway.json 的 addr 读；读不到就默认本地。
export function gatewayAddr() {
  try {
    const g = JSON.parse(readFileSync(paths().gateway, "utf8"))
    if (g && g.addr) return g.addr
  } catch {}
  return "127.0.0.1:3425"
}

// 找第一个带 admin 权限（local/any）的 gateway key。没有返回 null。
export function adminKey() {
  try {
    const keys = JSON.parse(readFileSync(paths().callerKeys, "utf8"))
    if (Array.isArray(keys)) {
      const k = keys.find((x) => x && (x.admin === "local" || x.admin === "any") && x.secret)
      return k ? k.secret : null
    }
  } catch {}
  return null
}

// 读 providers.json：返回 { byId, keyProviders(有 chat/responses/baseAPI 的 URL+key 型) }
export function providersMap() {
  try {
    const d = JSON.parse(readFileSync(paths().providers, "utf8"))
    const list = Array.isArray(d.providers) ? d.providers : []
    const byId = new Map()
    for (const p of list) byId.set(p.id, p)
    return { byId, list }
  } catch {
    return { byId: new Map(), list: [] }
  }
}
