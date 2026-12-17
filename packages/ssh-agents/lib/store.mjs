// Server profiles and last probe snapshots, kept under
// <magpie config>/ssh-agents/ (servers.json, cache.json).

import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import { dataDir } from "./gateway.mjs"

const SAFE_HOST = /^[A-Za-z0-9._:@/\[\]%-]+$/

function bad(msg) {
  const e = new Error(msg)
  e.status = 400
  return e
}

export function normalizeServer(raw, prev = null) {
  if (!raw || typeof raw !== "object") throw bad("服务器配置格式不正确")
  const host = String(raw.host || "").trim()
  if (!host) throw bad("请填写 SSH 主机")
  if (host.length > 200 || !SAFE_HOST.test(host) || host.startsWith("-")) {
    throw bad("SSH 主机只能包含主机名、IP、user@host 或 ~/.ssh/config 里的别名")
  }
  const name = (String(raw.name || "").trim() || host).slice(0, 80)
  const user = String(raw.user || "").trim()
  if (user && (user.length > 100 || !/^[A-Za-z0-9._@-]+$/.test(user) || user.startsWith("-"))) {
    throw bad("SSH 用户名格式不正确")
  }
  let port = null
  if (raw.port !== undefined && raw.port !== null && String(raw.port).trim() !== "") {
    const n = Number(raw.port)
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw bad("SSH 端口必须是 1–65535 的整数")
    port = n
  }
  const identityFile = String(raw.identityFile || "").trim()
  if (identityFile && (identityFile.length > 500 || /[\r\n\0]/.test(identityFile) || identityFile.startsWith("-"))) {
    throw bad("私钥路径格式不正确")
  }
  let gatewayUrl = String(raw.gatewayUrl || "").trim().replace(/\/+$/, "")
  if (gatewayUrl) {
    try {
      const u = new URL(gatewayUrl)
      if (!/^https?:$/.test(u.protocol) || !u.host) throw new Error("bad")
    } catch {
      throw bad("网关地址必须是 http:// 或 https:// 开头的地址，例如 http://192.168.1.10:3425")
    }
    if (gatewayUrl.length > 300) throw bad("网关地址太长")
  }
  const id = prev?.id || (typeof raw.id === "string" && /^[a-f0-9]{8}$/.test(raw.id) ? raw.id : crypto.randomBytes(4).toString("hex"))
  const now = new Date().toISOString()
  return {
    id,
    name,
    host,
    user,
    port,
    identityFile,
    gatewayUrl,
    createdAt: prev?.createdAt || (typeof raw.createdAt === "string" ? raw.createdAt : now),
    updatedAt: now,
  }
}

function atomicWrite(file, text, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`
  fs.writeFileSync(tmp, text, { encoding: "utf8", mode })
  fs.renameSync(tmp, file)
}

export class Store {
  constructor(dir = dataDir()) {
    this.dir = dir
    fs.mkdirSync(dir, { recursive: true })
    this.serversFile = path.join(dir, "servers.json")
    this.cacheFile = path.join(dir, "cache.json")
    this.servers = []
    this.cache = {}
    this.load()
  }

  load() {
    try {
      const doc = JSON.parse(fs.readFileSync(this.serversFile, "utf8"))
      if (Array.isArray(doc?.servers)) {
        // A hand-edited or older servers.json skips the HTTP validation path;
        // normalize every entry again so a host starting with "-" cannot reach
        // ssh as an option.
        const valid = []
        for (const raw of doc.servers) {
          try {
            valid.push(normalizeServer(raw))
          } catch {}
        }
        this.servers = valid
      }
    } catch {}
    try {
      const doc = JSON.parse(fs.readFileSync(this.cacheFile, "utf8"))
      if (doc && typeof doc === "object") this.cache = doc
    } catch {}
  }

  saveServers(servers) {
    atomicWrite(this.serversFile, JSON.stringify({ servers }, null, 2) + "\n", 0o600)
    this.servers = servers
  }

  listServers() {
    return this.servers
  }

  getServer(id) {
    const s = this.servers.find((x) => x.id === id)
    if (!s) throw bad("找不到该服务器")
    return s
  }

  replaceServers(input) {
    if (!Array.isArray(input)) throw bad("servers 必须是数组")
    if (input.length > 100) throw bad("最多保存 100 个服务器")
    const prevById = new Map(this.servers.map((s) => [s.id, s]))
    const seen = new Set()
    const out = []
    for (const raw of input) {
      const prev = raw && typeof raw.id === "string" ? prevById.get(raw.id) || null : null
      const s = normalizeServer(raw, prev)
      if (seen.has(s.id)) throw bad("服务器 id 重复")
      seen.add(s.id)
      out.push(s)
    }
    this.saveServers(out)
    // Drop cached probes of removed servers.
    let changed = false
    for (const k of Object.keys(this.cache)) {
      if (!seen.has(k)) {
        delete this.cache[k]
        changed = true
      }
    }
    if (changed) this.saveCache()
    return out
  }

  getProbe(id) {
    return this.cache[id] || null
  }

  setProbe(id, probe) {
    this.cache[id] = probe
    this.saveCache()
  }

  clearProbe(id) {
    if (id in this.cache) {
      delete this.cache[id]
      this.saveCache()
    }
  }

  saveCache() {
    try {
      atomicWrite(this.cacheFile, JSON.stringify(this.cache, null, 2) + "\n", 0o600)
    } catch {}
  }
}
