// The host part: a read-only service on 127.0.0.1 that serves the routing's
// last order, read from magpie's log. The settings page (sandboxed, no
// network, no fs) cannot see the gateway's state; a page may only navigate
// itself elsewhere, so the page links here and this serves that view.
//
// One order line is written by the gateway every exportMs (15 minutes), and
// on every request with `debug`. Reading the last 256 KiB of the log keeps
// this cheap; the port is the page service's (magpie.page.service).

import { closeSync, fstatSync, openSync, readSync } from "node:fs"

import { parseOrder } from "./lib/order.mjs"
import { statusPage } from "./lib/status.mjs"

const DEFAULT_PORT = 3488
const TAIL = 256 * 1024

let server = null
let logPath = ""

function findLog() {
  if (logPath) return logPath
  try {
    const p = Bun.spawnSync(["magpie", "log", "--path"])
    if (p.exitCode === 0) {
      const said = p.stdout.toString().trim()
      if (said) logPath = said.split("\n").pop()
    }
  } catch {}
  if (!logPath && process.env.HOME) logPath = process.env.HOME + "/.local/state/magpie/app.log"
  return logPath
}

function tailRead(path) {
  const fd = openSync(path, "r")
  try {
    const size = fstatSync(fd).size
    const start = Math.max(0, size - TAIL)
    const buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    return buf.toString("utf8")
  } finally {
    closeSync(fd)
  }
}

function lastOrder() {
  const path = findLog()
  if (!path) return null
  try {
    return parseOrder(tailRead(path))
  } catch {
    return null
  }
}

function start(options) {
  if (server) return server
  const port = Number(options?.port) > 0 ? Number(options.port) : DEFAULT_PORT
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname.endsWith("/order.json")) return Response.json(lastOrder())
        const lang = (req.headers.get("accept-language") || "").toLowerCase().includes("zh") ? "zh" : "en"
        return new Response(statusPage(lastOrder(), lang), {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        })
      },
    })
    console.log("[latency-aware] current order on http://127.0.0.1:" + server.port)
  } catch (err) {
    console.error("[latency-aware] could not start:", err?.message || err)
  }
  return server
}

// magpie takes every exported function as a plugin; the v1 form exports the
// host part alone, so importing this file starts nothing.
export default {
  id: "magpie-latency-aware",
  server: async (input, options) => {
    start(options)
    return {}
  },
}