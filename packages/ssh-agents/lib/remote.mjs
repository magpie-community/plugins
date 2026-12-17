// SSH transport and the little scripts run on the remote server.
//
// One transport interface is used everywhere: run(script) pipes a POSIX sh
// script into the remote `sh -s` and returns { code, stdout, stderr, timedOut }.
// Tests swap in a local transport that runs the same script under Git sh with
// HOME pointed at a temporary folder.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export class RemoteError extends Error {
  constructor(message, extra = {}) {
    super(message)
    this.name = "RemoteError"
    Object.assign(this, extra)
  }
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

export function b64Lines(text) {
  const b = Buffer.from(String(text), "utf8").toString("base64")
  const out = []
  for (let i = 0; i < b.length; i += 76) out.push(b.slice(i, i + 76))
  if (!out.length) out.push("")
  return out.join("\n")
}

export function expandHome(p) {
  const s = String(p || "")
  if (s === "~") return os.homedir()
  if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(os.homedir(), s.slice(2))
  return s
}

// ── executables ───────────────────────────────────────────────────────────

let sshBinCache
export function resolveSshBin() {
  if (sshBinCache !== undefined) return sshBinCache
  const env = String(process.env.MAGPIE_SSH_AGENTS_SSH || "").trim()
  const candidates = []
  if (env) candidates.push(env)
  if (process.platform === "win32") {
    candidates.push("ssh", "C:\\Windows\\System32\\OpenSSH\\ssh.exe", "C:\\Program Files\\Git\\usr\\bin\\ssh.exe")
  } else {
    candidates.push("/usr/bin/ssh", "/usr/local/bin/ssh", "ssh")
  }
  for (const c of candidates) {
    try {
      const r = Bun.spawnSync([c, "-V"], { stdout: "ignore", stderr: "ignore" })
      if (r.exitCode === 0) {
        sshBinCache = c
        return c
      }
    } catch {}
  }
  sshBinCache = env || "ssh"
  return sshBinCache
}

let shBinCache
export function resolveShBin() {
  if (shBinCache !== undefined) return shBinCache
  const env = String(process.env.MAGPIE_SSH_AGENTS_SH || "").trim()
  const candidates = []
  if (env) candidates.push(env)
  if (process.platform === "win32") {
    candidates.push("C:\\Program Files\\Git\\usr\\bin\\sh.exe", "C:\\Program Files\\Git\\bin\\sh.exe", "sh")
  } else {
    candidates.push("/bin/sh", "sh")
  }
  for (const c of candidates) {
    try {
      const r = Bun.spawnSync([c, "-c", "echo ok"], { stdout: "ignore", stderr: "ignore" })
      if (r.exitCode === 0) {
        shBinCache = c
        return c
      }
    } catch {}
  }
  shBinCache = candidates[0]
  return shBinCache
}

async function spawnPipe(argv, script, { timeoutMs, env }) {
  let proc
  try {
    proc = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: env || process.env })
  } catch (e) {
    throw new RemoteError(`无法启动 ${argv[0]}：${e?.message || e}`)
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      proc.kill()
    } catch {}
  }, timeoutMs)
  try {
    try {
      proc.stdin.write(script)
      await proc.stdin.end()
    } catch {}
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { code, stdout, stderr, timedOut }
  } finally {
    clearTimeout(timer)
  }
}

// sshTransport runs scripts on a real server through the OpenSSH client.
export function sshTransport(server, cfg = {}) {
  const sshBin = cfg.sshBin || resolveSshBin()
  const hostKeyChecking = cfg.hostKeyChecking || "accept-new"
  const connectTimeout = cfg.connectTimeout ?? 8
  return {
    async run(script, opts = {}) {
      const args = []
      if (server.identityFile) args.push("-i", expandHome(server.identityFile))
      if (server.port) args.push("-p", String(server.port))
      if (server.user) args.push("-l", server.user)
      args.push("-o", "BatchMode=yes")
      args.push("-o", `ConnectTimeout=${connectTimeout}`)
      args.push("-o", `StrictHostKeyChecking=${hostKeyChecking}`)
      args.push("-o", "LogLevel=ERROR")
      args.push("--", server.host, "sh", "-s")
      return spawnPipe([sshBin, ...args], script, {
        timeoutMs: opts.timeoutMs ?? cfg.timeoutMs ?? 30000,
        env: process.env,
      })
    },
  }
}

// localTransport is for tests: run sh -s on this computer with HOME set to
// homeDir (and a few harmless replacements for whoami/hostname). Pass
// `path` to replace the inherited PATH, so agent binaries installed on the
// test machine cannot leak into probe results.
export function localTransport(homeDir, cfg = {}) {
  const shBin = cfg.shBin || resolveShBin()
  const home = process.platform === "win32" ? String(homeDir).replace(/\\/g, "/") : String(homeDir)
  const baseEnv = { ...process.env, HOME: home, USER: process.env.USER || "tester" }
  if (cfg.path !== undefined) {
    for (const key of Object.keys(baseEnv)) if (key.toLowerCase() === "path") delete baseEnv[key]
    baseEnv.PATH = cfg.path
  }
  return {
    async run(script, opts = {}) {
      return spawnPipe([shBin, "-s"], script, {
        timeoutMs: opts.timeoutMs ?? cfg.timeoutMs ?? 30000,
        env: baseEnv,
      })
    },
  }
}

// ── script fragments ──────────────────────────────────────────────────────

function emitFileFn() {
  return [
    "emit_file() {",
    '  p="$HOME/$1"',
    '  if [ -f "$p" ]; then',
    '    sz=$(wc -c < "$p" 2>/dev/null | tr -d " ")',
    '    if [ "${sz:-0}" -le 1048576 ]; then',
    '      echo "FILE $1 1"',
    "      base64 < \"$p\" | tr -d '\\r'",
    '      echo "ENDFILE"',
    "    else",
    '      echo "FILE $1 2"',
    '      echo "ENDFILE"',
    "    fi",
    '  elif [ -e "$p" ] || [ -L "$p" ]; then',
    '    echo "FILE $1 3"',
    '    echo "ENDFILE"',
    "  else",
    '    echo "FILE $1 0"',
    '    echo "ENDFILE"',
    "  fi",
    "}",
  ]
}

function gatewayCheckLines(candidateUrls) {
  const urls = (candidateUrls || []).map((u) => shellQuote(String(u).replace(/\/+$/, "")))
  return [
    'echo "GW_BEGIN"',
    'if command -v curl >/dev/null 2>&1; then',
    "  gwcheck() {",
    urls.length ? `    for u in ${urls.join(" ")}; do` : "    for u in ; do",
    // Reachability and Magpie identity without any credential: no key leaves
    // this computer during a probe, and no credential appears in the remote
    // curl's argv. Magpie answers an unauthenticated request with "magpie
    // gateway key", and its loopback root names itself magpie.
    `      resp=$(curl -s -m 3 -w '\\n%{http_code}' "$u/v1/models" 2>/dev/null || true)`,
    `      code=$(printf '%s\\n' "$resp" | tail -n 1)`,
    `      body=$(printf '%s\\n' "$resp" | sed '$d')`,
    '      mag=0',
    `      case "$body" in *"magpie gateway key"*|*'"name":"magpie"'*|*'"name": "magpie"'*) mag=1;; esac`,
    '      if [ "$mag" = "0" ]; then',
    `        body=$(curl -s -m 3 "$u/" 2>/dev/null || true)`,
    `        case "$body" in *"magpie gateway key"*|*'"name":"magpie"'*|*'"name": "magpie"'*) mag=1;; esac`,
    '      fi',
    '      echo "GW $(b64 "$u") $(b64 "${code:-000}") $mag"',
    '      [ -n "$code" ] && [ "$code" != "000" ] && [ "$mag" = "1" ] && break',
    "    done",
    "  }",
    "  gwcheck",
    "fi",
    'echo "GW_END"',
  ]
}

const PROBE_EXISTS = [
  ".claude",
  ".claude.json",
  ".claude/settings.json",
  ".codex",
  ".codex/config.toml",
  ".config/opencode",
  ".config/opencode/opencode.json",
  ".config/opencode/opencode.jsonc",
  ".grok",
  ".grok/config.toml",
  ".dsh",
  ".dsh/settings.yaml",
  ".dsh/profiles/web/cordis.patch.yml",
]

const PROBE_FILES = [
  ".claude/settings.json",
  ".codex/config.toml",
  ".config/opencode/opencode.json",
  ".config/opencode/opencode.jsonc",
  ".grok/config.toml",
  ".dsh/settings.yaml",
  ".dsh/profiles/web/cordis.patch.yml",
  ".magpie-ssh-agents/state.json",
]

export function buildProbeScript({ candidateUrls = [] } = {}) {
  const lines = []
  lines.push("set -u")
  lines.push('command -v base64 >/dev/null 2>&1 || { echo "ERROR base64-missing"; exit 3; }')
  lines.push('NVM_BIN=""')
  lines.push('for d in "$HOME"/.nvm/versions/node/*/bin; do [ -d "$d" ] && NVM_BIN="$d:$NVM_BIN"; done')
  lines.push('export PATH="$HOME/.local/bin:$HOME/.grok/bin:$HOME/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$HOME/.cargo/bin:$HOME/.opencode/bin:${NVM_BIN}$PATH"')
  lines.push('b64() { printf "%s" "$1" | base64 | tr -d "\\r\\n"; }')
  lines.push('echo "PROTO 1"')
  lines.push('echo "KV user $(b64 "$(id -un 2>/dev/null || whoami 2>/dev/null || echo unknown)")"')
  lines.push('echo "KV home $(b64 "$HOME")"')
  lines.push('echo "KV host $(b64 "$(hostname 2>/dev/null || uname -n 2>/dev/null || true)")"')
  lines.push(
    'os=$( ( . /etc/os-release 2>/dev/null && printf "%s" "${PRETTY_NAME:-}" ) || true )'
  )
  lines.push('[ -n "$os" ] || os=$(uname -sr 2>/dev/null || true)')
  lines.push('echo "KV os $(b64 "$os")"')
  lines.push('echo "KV kernel $(b64 "$(uname -sr 2>/dev/null || true)")"')
  lines.push('if command -v curl >/dev/null 2>&1; then echo "KV curl $(b64 1)"; else echo "KV curl $(b64 0)"; fi')
  lines.push('for b in claude codex opencode grok dsh; do')
  lines.push('  p=$(command -v "$b" 2>/dev/null || true)')
  lines.push('  echo "BIN $b $(b64 "$p")"')
  lines.push("done")
  lines.push('exists() { if [ -e "$HOME/$1" ] || [ -L "$HOME/$1" ]; then echo "EXISTS $1 1"; else echo "EXISTS $1 0"; fi; }')
  for (const p of PROBE_EXISTS) lines.push(`exists ${shellQuote(p)}`)
  lines.push(...emitFileFn())
  for (const p of PROBE_FILES) lines.push(`emit_file ${shellQuote(p)}`)
  lines.push(...gatewayCheckLines(candidateUrls))
  lines.push('echo "END"')
  return lines.join("\n") + "\n"
}

export function buildReadScript(paths, { candidateUrls = [] } = {}) {
  const lines = []
  lines.push("set -u")
  lines.push('command -v base64 >/dev/null 2>&1 || { echo "ERROR base64-missing"; exit 3; }')
  lines.push('b64() { printf "%s" "$1" | base64 | tr -d "\\r\\n"; }')
  lines.push(...emitFileFn())
  for (const p of paths) lines.push(`emit_file ${shellQuote(p)}`)
  lines.push(...gatewayCheckLines(candidateUrls))
  lines.push('echo "END"')
  return lines.join("\n") + "\n"
}

// ── report parsing ────────────────────────────────────────────────────────

export function parseReport(stdout) {
  const report = {
    proto: 0,
    kv: {},
    bins: {},
    exists: {},
    files: {},
    fileState: {},
    gateway: [],
    errors: [],
    complete: false,
  }
  const lines = String(stdout ?? "").replace(/\r\n?/g, "\n").split("\n")
  const dec = (s) => {
    try {
      return Buffer.from(String(s || ""), "base64").toString("utf8")
    } catch {
      return ""
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line === "END") {
      report.complete = true
      break
    }
    if (line === "GW_BEGIN") {
      i++
      for (; i < lines.length && lines[i] !== "GW_END"; i++) {
        const m = /^GW\s+(\S+)\s+(\S+)(?:\s+([01]))?\s*$/.exec(lines[i])
        if (m) {
          const entry = { url: dec(m[1]), code: dec(m[2]) }
          if (m[3] !== undefined) entry.magpie = m[3] === "1"
          report.gateway.push(entry)
        }
      }
      continue
    }
    if (line.startsWith("PROTO ")) {
      report.proto = Number(line.slice(6)) || 0
      continue
    }
    if (line.startsWith("ERROR ")) {
      report.errors.push(line.slice(6).trim())
      continue
    }
    if (line.startsWith("KV ")) {
      const m = /^KV\s+(\S+)\s+(\S*)\s*$/.exec(line)
      if (m) report.kv[m[1]] = dec(m[2])
      continue
    }
    if (line.startsWith("BIN ")) {
      const m = /^BIN\s+(\S+)\s+(\S*)\s*$/.exec(line)
      if (m) report.bins[m[1]] = dec(m[2])
      continue
    }
    if (line.startsWith("EXISTS ")) {
      const m = /^EXISTS\s+(\S+)\s+([01])\s*$/.exec(line)
      if (m) report.exists[m[1]] = m[2] === "1"
      continue
    }
    if (line.startsWith("FILE ")) {
      const m = /^FILE\s+(\S+)\s+(\d)\s*$/.exec(line)
      if (!m) continue
      const rel = m[1]
      const state = Number(m[2])
      report.fileState[rel] = state
      let b64 = ""
      let ended = false
      for (i = i + 1; i < lines.length; i++) {
        if (lines[i] === "ENDFILE") {
          ended = true
          break
        }
        b64 += lines[i].trim()
      }
      if (!ended) {
        report.errors.push("incomplete-file")
        break
      }
      report.files[rel] = state === 1 ? Buffer.from(b64, "base64").toString("utf8") : null
      continue
    }
  }
  return report
}

function transportError(res, what) {
  if (res.timedOut) return new RemoteError(`${what}超时`)
  const err = (res.stderr || "").trim()
  const out = (res.stdout || "").trim()
  const detail = err || out || `退出码 ${res.code}`
  const lower = detail.toLowerCase()
  if (/permission denied/.test(lower)) {
    return new RemoteError(`SSH 认证失败：${detail}（请先在终端确认 ssh 可以免密登录该服务器）`)
  }
  if (/host key verification failed|remote host identification has changed/.test(lower)) {
    return new RemoteError(`SSH 主机密钥校验失败：${detail}（请先在终端 ssh 一次确认主机指纹）`)
  }
  if (/could not resolve hostname|name or service not known/.test(lower)) {
    return new RemoteError(`无法解析主机名：${detail}`)
  }
  if (/connection refused|connection timed out|operation timed out|no route to host/.test(lower)) {
    return new RemoteError(`无法连接 SSH 服务器：${detail}`)
  }
  if (res.code === 127) return new RemoteError(`远端缺少命令：${detail}`)
  return new RemoteError(`${what}失败：${detail}`)
}

function checkReportErrors(report) {
  if (report.errors.includes("base64-missing")) {
    throw new RemoteError("远端服务器缺少 base64 命令（通常属于 coreutils），无法安全传输配置文件")
  }
}

// ── high level: probe, read, write, restore ───────────────────────────────

export async function probeRemote(transport, cfg) {
  const script = buildProbeScript(cfg)
  const res = await transport.run(script, { timeoutMs: cfg.timeoutMs ?? 25000 })
  if (res.code !== 0) throw transportError(res, "探测服务器")
  const report = parseReport(res.stdout)
  checkReportErrors(report)
  if (!report.complete) throw transportError(res, "探测服务器")
  const stateText = report.files[".magpie-ssh-agents/state.json"] || null
  return {
    remote: {
      user: report.kv.user || "",
      home: report.kv.home || "",
      host: report.kv.host || "",
      os: report.kv.os || "",
      kernel: report.kv.kernel || "",
      hasCurl: report.kv.curl === "1",
    },
    bins: report.bins,
    exists: report.exists,
    files: report.files,
    fileState: report.fileState,
    stateText,
    gateway: report.gateway,
  }
}

export async function readRemote(transport, paths, cfg = {}) {
  const all = [...new Set([...paths, ".magpie-ssh-agents/state.json"])]
  const script = buildReadScript(all, cfg)
  const res = await transport.run(script, { timeoutMs: cfg.timeoutMs ?? 30000 })
  if (res.code !== 0) throw transportError(res, "读取远端文件")
  const report = parseReport(res.stdout)
  checkReportErrors(report)
  if (!report.complete) throw transportError(res, "读取远端文件")
  const entries = {}
  for (const p of paths) {
    const state = report.fileState[p] ?? 0
    entries[p] = {
      exists: state !== 0,
      content: state === 1 ? report.files[p] : null,
    }
  }
  return {
    entries,
    stateText: report.files[".magpie-ssh-agents/state.json"] || null,
    gateway: report.gateway,
  }
}

const MANIFEST_REL = ".magpie-ssh-agents/state.json"

function decodePrefix() {
  return [
    'command -v base64 >/dev/null 2>&1 || { echo "ERROR base64-missing"; exit 3; }',
    'B64DEC="base64 -d"',
    'if ! base64 -d </dev/null >/dev/null 2>&1; then B64DEC="base64 -D"; fi',
  ]
}

function writeFileBlock(path, content, mode) {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "."
  const m = /^0[0-7]{3}$/.test(String(mode || "")) ? String(mode).slice(-3) : mode === 600 ? "600" : "644"
  const tag = `MAGPIE_B64_${Math.abs(hash(Buffer.from(path + "\0" + content))) % 100000000}`
  const lines = []
  lines.push(`mkdir -p "$HOME/${dir}"`)
  lines.push(`tmp="$HOME/${path}.magpie-tmp.$$"`)
  // Decode into a temporary file and rename it over the target: a failed
  // write never truncates the existing file. A file holding the key is
  // always tightened to 0600; any other existing file keeps its mode.
  lines.push(`$B64DEC > "$tmp" <<'${tag}'`)
  lines.push(b64Lines(content))
  lines.push(tag)
  lines.push(`chmod ${m} "$tmp" 2>/dev/null || true`)
  lines.push(`if [ -f "$HOME/${path}" ] && [ "${m}" != "600" ]; then`)
  lines.push(`  perm=$(stat -c %a "$HOME/${path}" 2>/dev/null || stat -f %Lp "$HOME/${path}" 2>/dev/null || true)`)
  lines.push(`  [ -n "$perm" ] && chmod "$perm" "$tmp" 2>/dev/null || true`)
  lines.push(`fi`)
  lines.push(`mv -f "$tmp" "$HOME/${path}"`)
  return lines
}

function hash(buf) {
  let h = 2166136261
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i]
    h = Math.imul(h, 16777619)
  }
  return h | 0
}

function manifestBlock(manifestText) {
  const tag = "MAGPIE_MANIFEST_B64"
  const lines = []
  lines.push(`mkdir -p "$HOME/.magpie-ssh-agents"`)
  lines.push(`tmp="$HOME/${MANIFEST_REL}.magpie-tmp.$$"`)
  lines.push(`$B64DEC > "$tmp" <<'${tag}'`)
  lines.push(b64Lines(manifestText))
  lines.push(tag)
  lines.push(`chmod 600 "$tmp"`)
  lines.push(`mv "$tmp" "$HOME/${MANIFEST_REL}"`)
  return lines
}

function safeRel(p) {
  const s = String(p || "")
  if (!s || s.startsWith("/") || s.split("/").includes("..") || !/^[A-Za-z0-9._/-]+$/.test(s)) {
    throw new RemoteError(`不安全的远端路径：${p}`)
  }
  return s
}

export async function writeRemote(transport, { backups = [], files = [], manifestText, timeoutMs = 45000 }) {
  const lines = ["set -eu", "umask 022", ...decodePrefix(), 'mkdir -p "$HOME/.magpie-ssh-agents"']
  for (const b of backups) {
    const src = safeRel(b.path)
    const dst = safeRel(b.backupPath)
    const dir = dst.includes("/") ? dst.slice(0, dst.lastIndexOf("/")) : "."
    lines.push(`mkdir -p "$HOME/${dir}"`)
    lines.push(`cp -p "$HOME/${src}" "$HOME/${dst}"`)
  }
  for (const f of files) {
    const rel = safeRel(f.path)
    lines.push(...writeFileBlock(rel, f.content, f.mode))
  }
  lines.push(...manifestBlock(manifestText))
  lines.push('echo "OK"')
  const res = await transport.run(lines.join("\n") + "\n", { timeoutMs })
  if (res.code !== 0 || !res.stdout.includes("OK")) throw transportError(res, "写入远端配置")
  return { ok: true }
}

// Apply the per-file writes/deletes a disconnect computed, then replace the
// manifest in the same remote command. Every path is checked before the
// script is sent.
export async function applyRemoteChanges(transport, { writes = [], deletes = [], manifestText, backupDir = "", timeoutMs = 45000 } = {}) {
  const lines = ["set -eu", "umask 022", ...decodePrefix()]
  for (const p of deletes) lines.push(`rm -f "$HOME/${safeRel(p)}"`)
  for (const f of writes) lines.push(...writeFileBlock(safeRel(f.path), f.content, f.mode))
  if (/^[A-Za-z0-9._-]+$/.test(String(backupDir || ""))) {
    lines.push(`rm -rf "$HOME/.magpie-ssh-agents/backups/${backupDir}"`)
  }
  lines.push(...manifestBlock(manifestText))
  lines.push('echo "OK"')
  const res = await transport.run(lines.join("\n") + "\n", { timeoutMs })
  if (res.code !== 0 || !res.stdout.includes("OK")) throw transportError(res, "恢复远端配置")
  return { ok: true }
}

export function fileExistsLocally(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}


