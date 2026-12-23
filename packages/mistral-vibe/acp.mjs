// A JSON-RPC 2.0 connection to vibe-acp over its stdio, one message per
// line, as the Agent Client Protocol has it. Shaped after agy-cli's
// OneshotAcpClient (oneshot-acp.mjs, MIT).
import { spawn, spawnSync } from "node:child_process"
import { vibeSpawnSpec } from "./platform.mjs"

export class AcpError extends Error {
  constructor(code, message, data) {
    super(message || `ACP error ${code}`)
    this.code = code
    this.data = data
  }
}

export class AcpConnection {
  // onRequest(method, params) answers the agent's own requests
  // (session/request_permission); onNotify(method, params) takes its
  // notifications (session/update).
  constructor(child, { onRequest, onNotify, onExit } = {}) {
    this.child = child
    this.onRequest = onRequest
    this.onNotify = onNotify
    this.nextId = 0
    this.pending = new Map()
    this.buffer = ""
    this.closed = false
    this.stderr = ""
    child.stdin?.on("error", () => {})
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => this.#onData(chunk))
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk) => {
      // the last few KB, for an error's message
      this.stderr = (this.stderr + chunk).slice(-8192)
    })
    child.on("exit", (code, signal) => {
      const why = new Error(`vibe-acp exited (${signal || code})${this.stderr ? ": " + lastLine(this.stderr) : ""}`)
      this.close(why)
      onExit?.(why)
    })
    child.on("error", (error) => {
      this.close(error)
      onExit?.(error)
    })
  }

  request(method, params, timeoutMs = 0) {
    if (this.closed) return Promise.reject(new Error(`vibe-acp closed before ${method}`))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`vibe-acp didn't answer ${method} within ${Math.round(timeoutMs / 1000)}s`))
        }, timeoutMs)
        entry.timer.unref?.()
      }
      this.pending.set(id, entry)
      this.#write({ jsonrpc: "2.0", id, method, params }, (err) => {
        if (entry.timer) clearTimeout(entry.timer)
        this.pending.delete(id)
        reject(err)
      })
    })
  }

  notify(method, params) {
    if (!this.closed) this.#write({ jsonrpc: "2.0", method, params })
  }

  close(err) {
    if (this.closed) return
    this.closed = true
    const reason = err || new Error("vibe-acp connection closed")
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(reason)
    }
    this.pending.clear()
  }

  // kill ends vibe-acp and everything it started (its MCP servers among
  // them): the process group on Unix, the tree on Windows.
  kill() {
    this.close()
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    if (process.platform === "win32") {
      try { spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true, timeout: 10_000 }) } catch {}
      return
    }
    try { process.kill(-child.pid, "SIGKILL") } catch {
      try { child.kill("SIGKILL") } catch {}
    }
  }

  #write(msg, onError) {
    try {
      this.child.stdin.write(JSON.stringify(msg) + "\n")
    } catch (err) {
      onError?.(err)
    }
  }

  #onData(chunk) {
    this.buffer += chunk
    let nl
    while ((nl = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, nl).trim()
      this.buffer = this.buffer.slice(nl + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue // a log line on stdout is not a message
      }
      this.#dispatch(msg)
    }
  }

  async #dispatch(msg) {
    if (!msg || typeof msg !== "object") return
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      if (entry.timer) clearTimeout(entry.timer)
      if (msg.error) entry.reject(new AcpError(msg.error.code, msg.error.message, msg.error.data))
      else entry.resolve(msg.result)
      return
    }
    if (typeof msg.method !== "string") return
    if (msg.id === undefined) {
      try { this.onNotify?.(msg.method, msg.params ?? {}) } catch {}
      return
    }
    let result
    try {
      result = await this.onRequest?.(msg.method, msg.params ?? {})
    } catch (error) {
      this.#write({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(error?.message || error) } })
      return
    }
    if (result === undefined) {
      this.#write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `${msg.method} is not supported` } })
      return
    }
    this.#write({ jsonrpc: "2.0", id: msg.id, result })
  }
}

function lastLine(text) {
  const lines = String(text).trim().split(/\r?\n/).filter(Boolean)
  return (lines[lines.length - 1] || "").slice(0, 400)
}

// spawnFailure is what a vibe-acp that won't start is answered with: what
// failed and what the user can do about it, not the raw error spawn threw
// (EINVAL on Windows for a .cmd, #2603).
function spawnFailure(file, error) {
  const e = new Error(`couldn't start vibe-acp (${file}): ${error?.message || error}. Set VIBE_ACP_PATH to the vibe-acp program, or run \`uv tool install mistral-vibe\``)
  e.status = 503
  return e
}

// spawnAcp starts vibe-acp in its own process group (Unix), so kill()
// reaches the MCP servers it starts too. A .cmd or .bat on Windows is run
// by cmd.exe (vibeSpawnSpec): Node and Bun refuse to spawn one directly
// (spawn EINVAL, since the CVE-2024-27980 fix), so a VIBE_ACP_PATH naming
// one needs the shell to run it. A spawn that fails at once is answered
// with a message the user can act on, not a raw error (#2603).
export function spawnAcp(file, args, { cwd, env, spawn: spawnFn = spawn } = {}) {
  const windows = process.platform === "win32"
  const spec = vibeSpawnSpec(file, args)
  try {
    return spawnFn(spec.file, spec.args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: !windows,
      windowsHide: true,
      ...spec.options,
    })
  } catch (error) {
    throw spawnFailure(file, error)
  }
}
