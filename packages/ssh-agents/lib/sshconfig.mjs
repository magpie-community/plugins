// Read ~/.ssh/config for concrete host aliases that can be imported as servers.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

function sshConfigPath() {
  return process.env.MAGPIE_SSH_AGENTS_SSH_CONFIG || path.join(os.homedir(), ".ssh", "config")
}

// parseSshConfig turns an OpenSSH client config into concrete Host entries.
// First value wins, as ssh itself resolves options; Include lines are followed
// one level deep.
export function parseSshConfig(text, { home = os.homedir(), depth = 0 } = {}) {
  const hosts = []
  let current = []
  const lines = String(text ?? "").split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#")) continue
    const m = /^([A-Za-z][A-Za-z0-9]*)\s*(?:=\s*|\s+)(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = m[2].trim().replace(/^"(.*)"$/, "$1")
    if (key === "host") {
      const patterns = value.split(/\s+/).filter(Boolean)
      const concrete = patterns.filter((p) => !/[*?!]/.test(p))
      current = concrete.map((alias) => ({ alias, hostname: "", user: "", port: "", identityFile: "", proxyJump: "" }))
      hosts.push(...current)
      continue
    }
    if (key === "include" && depth < 1) {
      const files = []
      for (const part of value.split(/\s+/)) {
        let p = part
        if (p.startsWith("~/")) p = path.join(home, p.slice(2))
        if (!path.isAbsolute(p)) p = path.join(home, ".ssh", p)
        try {
          if (p.includes("*")) {
            const dir = path.dirname(p)
            const re = new RegExp(
              "^" + path.basename(p).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"
            )
            for (const name of fs.readdirSync(dir)) if (re.test(name)) files.push(path.join(dir, name))
          } else {
            files.push(p)
          }
        } catch {}
      }
      for (const f of files) {
        try {
          hosts.push(...parseSshConfig(fs.readFileSync(f, "utf8"), { home, depth: depth + 1 }))
        } catch {}
      }
      continue
    }
    for (const h of current) {
      if (key === "hostname" && !h.hostname) h.hostname = value
      else if (key === "user" && !h.user) h.user = value
      else if (key === "port" && !h.port) h.port = value
      else if (key === "identityfile" && !h.identityFile) h.identityFile = value
      else if (key === "proxyjump" && !h.proxyJump) h.proxyJump = value
    }
  }
  return hosts
}

export function readSshConfigHosts() {
  try {
    const text = fs.readFileSync(sshConfigPath(), "utf8")
    const seen = new Set()
    return parseSshConfig(text)
      .filter((h) => {
        if (!h.alias || seen.has(h.alias)) return false
        seen.add(h.alias)
        return true
      })
      .map((h) => ({
        alias: h.alias,
        hostname: h.hostname || h.alias,
        user: h.user,
        port: h.port,
        identityFile: h.identityFile,
        proxyJump: h.proxyJump,
      }))
  } catch {
    return []
  }
}
