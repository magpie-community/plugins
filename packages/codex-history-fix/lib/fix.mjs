import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const BACKUP_PREFIX = "config.toml.bak.magpie-codex-history-fix"
export const DEFAULT_MCP_TIMEOUT_SEC = 15
export const TIMEOUT_SERVERS = ["magpie", "playwright", "threejs-devtools"]

export function defaultCodexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex")
}

export function resolveCodexHome(value) {
  const raw = String(value || "").trim()
  if (!raw) return defaultCodexHome()
  if (raw === "~") return os.homedir()
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return path.join(os.homedir(), raw.slice(2))
  return path.resolve(raw)
}

export function configPathOf(codexHome) {
  return path.join(codexHome, "config.toml")
}

function readText(file) {
  return fs.readFileSync(file, "utf8")
}

function eolOf(text) {
  return text.includes("\r\n") ? "\r\n" : "\n"
}

function linesOf(text) {
  return text.split(/\r?\n/)
}

function headerName(line) {
  const match = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/)
  return match ? match[1].trim() : ""
}

function firstTableLine(lines) {
  for (let i = 0; i < lines.length; i++) if (headerName(lines[i])) return i
  return lines.length
}

function topLevelRange(lines) {
  return [0, firstTableLine(lines)]
}

function sectionRange(lines, section) {
  for (let i = 0; i < lines.length; i++) {
    if (headerName(lines[i]) !== section) continue
    let end = i + 1
    while (end < lines.length && !headerName(lines[end])) end++
    return [i + 1, end]
  }
  return null
}

function keyLineIndex(lines, key, start, end) {
  const re = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`)
  for (let i = start; i < end; i++) if (re.test(lines[i])) return i
  return -1
}

function unquote(raw) {
  const value = String(raw || "").trim()
  if (!value) return ""
  if (value.startsWith('"')) {
    let end = 1
    for (; end < value.length; end++) {
      if (value[end] === "\\") end++
      else if (value[end] === '"') break
    }
    try {
      return JSON.parse(value.slice(0, end + 1))
    } catch {
      return value.slice(1, end)
    }
  }
  if (value.startsWith("'")) {
    const end = value.indexOf("'", 1)
    return end < 0 ? value.slice(1) : value.slice(1, end)
  }
  return value.replace(/\s+#.*$/, "").trim()
}

export function parseValue(raw) {
  const value = unquote(raw)
  if (value === "true") return true
  if (value === "false") return false
  if (/^-?\d+$/.test(value)) return Number(value)
  return value
}

export function getTopValue(text, key) {
  const lines = linesOf(text)
  const [start, end] = topLevelRange(lines)
  const i = keyLineIndex(lines, key, start, end)
  if (i < 0) return undefined
  return parseValue(lines[i].slice(lines[i].indexOf("=") + 1))
}

export function getSectionValue(text, section, key) {
  const lines = linesOf(text)
  const range = sectionRange(lines, section)
  if (!range) return undefined
  const i = keyLineIndex(lines, key, range[0], range[1])
  if (i < 0) return undefined
  return parseValue(lines[i].slice(lines[i].indexOf("=") + 1))
}

export function hasSection(text, section) {
  return sectionRange(linesOf(text), section) !== null
}

function literal(value) {
  return typeof value === "string" ? JSON.stringify(value) : String(value)
}

function setRangeValue(lines, key, value, start, end) {
  const i = keyLineIndex(lines, key, start, end)
  const line = `${key} = ${literal(value)}`
  if (i >= 0) {
    const before = lines[i]
    lines[i] = before.match(/^\s*/)?.[0] + line
    return
  }
  let at = end
  while (at > start && lines[at - 1].trim() === "") at--
  lines.splice(at, 0, line)
}

export function setTopValue(text, key, value) {
  const eol = eolOf(text)
  const lines = linesOf(text)
  const [start, end] = topLevelRange(lines)
  setRangeValue(lines, key, value, start, end)
  return lines.join(eol)
}

export function setSectionValue(text, section, key, value) {
  const eol = eolOf(text)
  const lines = linesOf(text)
  const range = sectionRange(lines, section)
  if (!range) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop()
    lines.push("", `[${section}]`, `${key} = ${literal(value)}`, "")
    return lines.join(eol)
  }
  setRangeValue(lines, key, value, range[0], range[1])
  return lines.join(eol)
}

export function inferGateway(text) {
  const candidates = [
    getTopValue(text, "chatgpt_base_url"),
    getTopValue(text, "openai_base_url"),
    getSectionValue(text, "model_providers.magpie", "base_url"),
  ]
  for (const value of candidates) {
    if (typeof value !== "string" || !value) continue
    try {
      const url = new URL(value)
      return {
        origin: url.origin,
        chatgptBaseUrl: `${url.origin}/backend-api/`,
        source: value,
      }
    } catch {}
  }
  return {
    origin: "http://127.0.0.1:3425",
    chatgptBaseUrl: "http://127.0.0.1:3425/backend-api/",
    source: "",
  }
}

export function inspectConfig({ codexHome = defaultCodexHome() } = {}) {
  const home = resolveCodexHome(codexHome)
  const configPath = configPathOf(home)
  const text = readText(configPath)
  const provider = getTopValue(text, "model_provider")
  const applicable = provider === "magpie" || hasSection(text, "model_providers.magpie")
  const gateway = inferGateway(text)
  const issues = []

  const currentChatgpt = getTopValue(text, "chatgpt_base_url")
  if (currentChatgpt !== gateway.chatgptBaseUrl) {
    issues.push({
      key: "chatgpt_base_url",
      current: currentChatgpt ?? "(missing)",
      desired: gateway.chatgptBaseUrl,
      why: "Keep ChatGPT and plugin lookups on the local magpie gateway",
    })
  }

  const apps = getSectionValue(text, "features", "apps")
  if (apps !== false) {
    issues.push({
      key: "features.apps",
      current: apps ?? "(missing)",
      desired: false,
      why: "Do not wait on the remote codex_apps MCP server while a history thread resumes",
    })
  }

  const remotePlugin = getSectionValue(text, "features", "remote_plugin")
  if (remotePlugin !== false) {
    issues.push({
      key: "features.remote_plugin",
      current: remotePlugin ?? "(missing)",
      desired: false,
      why: "Do not wait on the remote plugin catalog",
    })
  }

  for (const server of TIMEOUT_SERVERS) {
    const section = `mcp_servers.${server}`
    if (!hasSection(text, section)) continue
    const current = getSectionValue(text, section, "startup_timeout_sec")
    if (current === undefined || Number(current) > DEFAULT_MCP_TIMEOUT_SEC) {
      issues.push({
        key: `${section}.startup_timeout_sec`,
        current: current ?? "(missing)",
        desired: DEFAULT_MCP_TIMEOUT_SEC,
        why: "Fail a missing or slow local MCP server faster",
      })
    }
  }

  return {
    codexHome: home,
    configPath,
    provider,
    applicable,
    gateway,
    issues,
    needsFix: applicable && issues.length > 0,
    latestBackup: listBackups({ codexHome: home })[0]?.file || "",
    hash: createHash("sha256").update(text).digest("hex"),
  }
}

function backupName(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-")
  return `${BACKUP_PREFIX}.${stamp}`
}

export function applyFix({ codexHome = defaultCodexHome() } = {}) {
  const before = inspectConfig({ codexHome })
  if (!before.applicable) {
    return { ...before, applied: false, already: false, backup: null, changes: [] }
  }
  if (!before.needsFix) {
    return { ...before, applied: false, already: true, backup: null, changes: [] }
  }

  const original = readText(before.configPath)
  let next = original
  for (const issue of before.issues) {
    if (issue.key === "chatgpt_base_url") next = setTopValue(next, "chatgpt_base_url", issue.desired)
    else if (issue.key === "features.apps") next = setSectionValue(next, "features", "apps", false)
    else if (issue.key === "features.remote_plugin") next = setSectionValue(next, "features", "remote_plugin", false)
    else {
      const dot = issue.key.lastIndexOf(".")
      next = setSectionValue(next, issue.key.slice(0, dot), issue.key.slice(dot + 1), issue.desired)
    }
  }

  const backup = path.join(before.codexHome, backupName())
  fs.copyFileSync(before.configPath, backup)
  const tmp = `${before.configPath}.magpie-codex-history-fix.tmp`
  fs.writeFileSync(tmp, next, "utf8")
  fs.renameSync(tmp, before.configPath)

  return {
    ...inspectConfig({ codexHome }),
    applied: true,
    already: false,
    backup,
    changes: before.issues,
  }
}

export function listBackups({ codexHome = defaultCodexHome() } = {}) {
  const home = resolveCodexHome(codexHome)
  if (!fs.existsSync(home)) return []
  return fs
    .readdirSync(home)
    .filter((name) => name.startsWith(`${BACKUP_PREFIX}.`) && !name.startsWith(`${BACKUP_PREFIX}-revert.`))
    .map((name) => {
      const file = path.join(home, name)
      return { file, name, at: fs.statSync(file).mtimeMs }
    })
    .sort((a, b) => b.at - a.at)
}

export function revertLatest({ codexHome = defaultCodexHome() } = {}) {
  const home = resolveCodexHome(codexHome)
  const backups = listBackups({ codexHome: home })
  if (!backups.length) throw new Error("No config.toml backup made by this plugin was found")

  const configPath = configPathOf(home)
  const safety = path.join(home, `${BACKUP_PREFIX}-revert.${backupName().split(".").pop()}`)
  if (fs.existsSync(configPath)) fs.copyFileSync(configPath, safety)
  fs.copyFileSync(backups[0].file, configPath)

  return {
    ...inspectConfig({ codexHome: home }),
    reverted: true,
    restoredFrom: backups[0].file,
    safety,
  }
}
