// A stand-in for the OpenCode service on this computer, so the tests never read
// the user's real conversations.
//
// It answers the three endpoints the plugin uses — the session list, one
// conversation's messages, and the event stream — and lets a test push events
// into the stream and set the session rows, exactly as the real service would.
import { createServer } from "node:http"

const USER = "opencode"

export function startFakeService({ password = "fake-password", version = "2.4.4" } = {}) {
  /** @type {any[]} */
  let rows = []
  /** @type {Map<string, any[]>} */
  const messages = new Map()
  const clients = new Set()
  let authed = 0
  let refused = 0
  let down = false

  function authorized(req) {
    const want = "Basic " + Buffer.from(`${USER}:${password}`).toString("base64")
    return req.headers.authorization === want
  }

  const server = createServer((req, res) => {
    if (down) {
      res.writeHead(503)
      return res.end("down")
    }
    if (!authorized(req)) {
      refused++
      res.writeHead(401, { "content-type": "application/json" })
      return res.end(JSON.stringify({ error: "unauthorized" }))
    }
    authed++
    const url = new URL(req.url || "/", "http://127.0.0.1")
    if (url.pathname === "/api/session") {
      const limit = Number(url.searchParams.get("limit")) || 20
      res.writeHead(200, { "content-type": "application/json" })
      return res.end(JSON.stringify({ data: rows.slice(0, limit), cursor: "" }))
    }
    const m = url.pathname.match(/^\/api\/session\/([^/]+)\/message$/)
    if (m) {
      const id = decodeURIComponent(m[1])
      const limit = Number(url.searchParams.get("limit")) || 2
      res.writeHead(200, { "content-type": "application/json" })
      return res.end(JSON.stringify({ data: (messages.get(id) || []).slice(-limit) }))
    }
    if (url.pathname === "/api/event") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive"
      })
      res.write(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`)
      clients.add(res)
      req.on("close", () => clients.delete(res))
      return
    }
    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "not found" }))
  })

  return {
    get url() {
      return `http://127.0.0.1:${server.address().port}`
    },
    get password() {
      return password
    },
    version,
    get authed() {
      return authed
    },
    get refused() {
      return refused
    },
    get subscribers() {
      return clients.size
    },
    listen() {
      return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    },
    close() {
      for (const res of clients) {
        try {
          res.end()
        } catch {}
      }
      clients.clear()
      return new Promise((resolve) => server.close(resolve))
    },
    // The session list, newest first — the caller decides the order.
    setSessions(next) {
      rows = next
    },
    setMessages(sessionID, list) {
      messages.set(sessionID, list)
    },
    // One event on every open stream.
    push(ev) {
      const frame = `data: ${JSON.stringify(ev)}\n\n`
      for (const res of clients) {
        try {
          res.write(frame)
        } catch {}
      }
    },
    // Pretend the service went away: requests fail and streams close.
    goDown() {
      down = true
      for (const res of clients) {
        try {
          res.end()
        } catch {}
      }
      clients.clear()
    },
    comeBack() {
      down = false
    }
  }
}

// A session row as /api/session returns one: working when busy > idle.
export function sessionRow({ id, title = "", directory = "", model = "group/ds-all", agent = "build", busy = 0, idle = 0, parentID, updated } = {}) {
  const row = {
    id,
    title,
    location: { directory },
    model: { id: model, providerID: "magpie" },
    agent,
    time: { created: busy || idle || Date.now(), updated: updated || busy || idle || Date.now(), busy, idle }
  }
  if (parentID) row.parentID = parentID
  return row
}

// An assistant message as /api/session/:id/message returns one.
export function assistantMessage({ id, sessionID, created = Date.now(), content = [] }) {
  return { id, sessionID, type: "assistant", time: { created }, content }
}
