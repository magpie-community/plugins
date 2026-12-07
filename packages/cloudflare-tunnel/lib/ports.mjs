// Which local ports are listening, so the page can offer them instead of
// asking the user to remember numbers. Read-only: no scan of remote hosts.
import { spawn } from "node:child_process"

function run(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true })
    const out = []
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve(Buffer.concat(out).toString("utf8"))
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL")
      } catch {}
      finish()
    }, timeout)
    child.stdout.on("data", (b) => out.push(b))
    child.on("error", () => {
      clearTimeout(timer)
      resolve("")
    })
    child.on("close", () => {
      clearTimeout(timer)
      finish()
    })
  })
}

async function viaLsof() {
  const text = await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"])
  const rows = new Map()
  let pid = 0
  let command = ""
  for (const line of text.split("\n")) {
    if (!line) continue
    const tag = line[0]
    const value = line.slice(1)
    if (tag === "p") pid = Number(value) || 0
    else if (tag === "c") command = value
    else if (tag === "n") {
      const m = /^(.*):(\d+)$/.exec(value)
      if (!m) continue
      const port = Number(m[2])
      if (!port) continue
      const addr = m[1].replace(/^\[|\]$/g, "")
      const prev = rows.get(port)
      // Prefer the loopback binding when a port listens on both.
      if (!prev || (prev.address !== "127.0.0.1" && addr === "127.0.0.1")) {
        rows.set(port, { port, address: addr, pid, command })
      }
    }
  }
  return [...rows.values()]
}

async function viaSs() {
  const text = await run("ss", ["-ltnpH"])
  const rows = new Map()
  for (const line of text.split("\n")) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 4) continue
    const local = cols[3]
    const m = /^(.*):(\d+)$/.exec(local)
    if (!m) continue
    const port = Number(m[2])
    if (!port || rows.has(port)) continue
    const user = /users:\(\("([^"]+)",pid=(\d+)/.exec(line)
    rows.set(port, {
      port,
      address: m[1].replace(/^\[|\]$/g, "").replace(/^::ffff:/, ""),
      pid: user ? Number(user[2]) : 0,
      command: user ? user[1] : ""
    })
  }
  return [...rows.values()]
}

async function viaNetstat() {
  const text = await run("netstat", ["-ano", "-p", "tcp"])
  const rows = new Map()
  for (const line of text.split("\n")) {
    if (!/LISTENING/i.test(line)) continue
    const cols = line.trim().split(/\s+/)
    const local = cols[1]
    const pid = Number(cols[4])
    const m = /^(.*):(\d+)$/.exec(local || "")
    if (!m) continue
    const port = Number(m[2])
    if (!port || rows.has(port)) continue
    rows.set(port, { port, address: m[1], pid: pid || 0, command: "" })
  }
  return [...rows.values()]
}

export async function detectedPorts() {
  let rows = []
  try {
    if (process.platform === "darwin") rows = await viaLsof()
    else if (process.platform === "win32") rows = await viaNetstat()
    else rows = await viaSs()
  } catch {
    rows = []
  }
  return rows
    .filter((r) => r.port > 0 && r.port < 65536)
    .sort((a, b) => a.port - b.port)
}

// Probe a local HTTP service the way a browser would, briefly.
export async function probe(port, { path = "/", timeout = 4000 } = {}) {
  const url = `http://127.0.0.1:${Number(port)}${path.startsWith("/") ? path : `/${path}`}`
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  const started = Date.now()
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: "manual" })
    const text = await res.text().catch(() => "")
    const title = /<title[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(text)?.[1]?.trim() || ""
    return {
      ok: res.status < 500,
      status: res.status,
      title,
      ms: Date.now() - started,
      url,
      contentType: res.headers.get("content-type") || ""
    }
  } catch (e) {
    return { ok: false, status: 0, title: "", ms: Date.now() - started, url, error: e?.name === "AbortError" ? "timed out" : String(e?.message || e) }
  } finally {
    clearTimeout(timer)
  }
}
