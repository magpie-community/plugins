import { existsSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

const IS_WIN = process.platform === "win32"

export function defaultDaemonEndpoint() {
  if (IS_WIN) {
    const envPipe = (process.env.GEMINI_DESKTOP_PIPE || "").trim()
    if (envPipe) return envPipe
    const user = (process.env.USERNAME || os.userInfo().username || "user").replace(/[^A-Za-z0-9_-]/g, "_")
    return `\\\\.\\pipe\\gemini-desktop-bridge-${user}`
  }
  const envSock = (process.env.GEMINI_DESKTOP_SOCKET || "").trim()
  if (envSock) return envSock
  return path.join(os.homedir(), ".local", "state", "gemini-desktop", "bridge.sock")
}

export function isDaemonDisabled() {
  const v = (process.env.GEMINI_DESKTOP_NO_DAEMON || "").trim().toLowerCase()
  return v === "1" || v === "true" || v === "yes"
}

export function callDaemon(cmd, args = [], { timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    if (isDaemonDisabled()) {
      resolve({ handled: false, exitCode: 0, stdout: "" })
      return
    }
    const endpoint = defaultDaemonEndpoint()
    if (!IS_WIN && !existsSync(endpoint)) {
      resolve({ handled: false, exitCode: 0, stdout: "" })
      return
    }
    let settled = false
    let buf = ""
    const done = (val) => {
      if (settled) return
      settled = true
      try {
        sock.destroy()
      } catch {}
      resolve(val)
    }

    const sock = net.createConnection(endpoint)
    const timer = setTimeout(() => done({ handled: false, exitCode: 0, stdout: "" }), Math.max(400, timeoutMs))
    sock.on("error", () => {
      clearTimeout(timer)
      done({ handled: false, exitCode: 0, stdout: "" })
    })
    sock.on("connect", () => {
      try {
        sock.write(`${JSON.stringify({ cmd, args, timeout_sec: Math.max(2, timeoutMs / 1000) })}\n`)
      } catch {
        clearTimeout(timer)
        done({ handled: false, exitCode: 0, stdout: "" })
      }
    })
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8")
      if (buf.includes("\n")) {
        clearTimeout(timer)
        try {
          const obj = JSON.parse(buf.trim())
          done({
            handled: true,
            exitCode: Number(obj.exit_code ?? 0),
            stdout: String(obj.stdout || ""),
          })
        } catch {
          done({ handled: false, exitCode: 0, stdout: "" })
        }
      }
    })
    sock.on("end", () => {
      clearTimeout(timer)
      if (!buf.trim()) {
        done({ handled: false, exitCode: 0, stdout: "" })
        return
      }
      try {
        const obj = JSON.parse(buf.trim())
        done({
          handled: true,
          exitCode: Number(obj.exit_code ?? 0),
          stdout: String(obj.stdout || ""),
        })
      } catch {
        done({ handled: false, exitCode: 0, stdout: "" })
      }
    })
  })
}

export async function checkViaDaemon() {
  const res = await callDaemon("check", [], { timeoutMs: 2500 })
  if (!res.handled || !res.stdout) return null
  try {
    const obj = JSON.parse(res.stdout)
    if (obj && typeof obj === "object") return { ...obj, daemon_mode: true }
  } catch {}
  return null
}
