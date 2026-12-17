// Small helpers around the installed `magpie` CLI for the gateway key page
// controls. The page never handles the secret itself; the host service calls
// Magpie's own gateway-key commands and stores the new key in this plugin's
// options through `magpie plugin options`.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const GATEWAY_KEY_NAME = "SSH Agents"

export function parseGatewayKeyList(stdout) {
  const rows = []
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const t = line.trim()
    if (!t || /^ID\s+NAME\s+STATE/.test(t)) continue
    const cols = t.split(/\s{2,}/)
    if (cols.length < 4) continue
    const [id, name, state, masked, ...rest] = cols
    if (!/^[a-f0-9]{8,}$/i.test(id)) continue
    rows.push({
      id,
      name,
      state,
      masked,
      limit: rest[0] || "",
      models: rest[1] || "",
      accounts: rest[2] || "",
      access: rest[3] || "",
    })
  }
  return rows
}

export function parseNewSecret(stdout) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const secret = lines[lines.length - 1] || ""
  if (secret.length < 8 || secret.length > 256 || /\s/.test(secret)) {
    throw new Error("Magpie 没有返回有效的网关密钥")
  }
  return secret
}

export function maskSecret(key) {
  const s = String(key || "")
  if (!s) return ""
  if (s.length <= 10) return `${s.slice(0, 1)}…${s.slice(-2)}`
  if (s.startsWith("sk-magpie-key-")) return `sk-magpie-key-…${s.slice(-6)}`
  return `${s.slice(0, 8)}…${s.slice(-6)}`
}

export function matchGatewayKeyRow(rows, key) {
  const secret = String(key || "").trim()
  if (secret.length >= 6) {
    const suffix = secret.slice(-6)
    const bySuffix = rows.find((r) => r.masked && r.masked.endsWith(suffix))
    if (bySuffix) return bySuffix
  }
  return null
}

function readStream(stream) {
  if (!stream) return Promise.resolve("")
  return (async () => {
    const chunks = []
    for await (const chunk of stream) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk))
    }
    return Buffer.concat(chunks).toString("utf8")
  })()
}

export function resolveMagpieBin() {
  const explicit = String(process.env.MAGPIE_SSH_AGENTS_MAGPIE_BIN || "").trim()
  if (explicit) return explicit
  const names = process.platform === "win32" ? ["magpie.exe", "magpie"] : ["magpie"]
  for (const name of names) {
    try {
      const found = Bun.which ? Bun.which(name) : null
      if (found) return found
    } catch {}
  }
  const homeBin = path.join(os.homedir(), ".local", "bin", process.platform === "win32" ? "magpie.exe" : "magpie")
  if (fs.existsSync(homeBin)) return homeBin
  if (/^magpie(\.exe)?$/i.test(path.basename(process.execPath || ""))) return process.execPath
  return ""
}

export async function runMagpieCli(args, { bin, timeoutMs = 90000 } = {}) {
  const executable = bin || resolveMagpieBin()
  if (!executable) throw new Error("找不到 magpie 命令；可设置环境变量 MAGPIE_SSH_AGENTS_MAGPIE_BIN")
  let proc
  try {
    proc = Bun.spawn([executable, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  } catch (e) {
    throw new Error(`无法运行 magpie：${e?.message || e}`)
  }
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        proc.kill()
      } catch {}
      reject(new Error("magpie 命令超时"))
    }, timeoutMs)
  })
  try {
    const [stdout, stderr, code] = await Promise.race([
      Promise.all([readStream(proc.stdout), readStream(proc.stderr), proc.exited]),
      timeout,
    ])
    if (code !== 0) {
      const why = (stderr || stdout || `退出码 ${code}`).trim().slice(0, 300)
      throw new Error(`magpie ${args.slice(0, 2).join(" ")} 失败：${why}`)
    }
    return { code, stdout, stderr }
  } finally {
    clearTimeout(timer)
  }
}
