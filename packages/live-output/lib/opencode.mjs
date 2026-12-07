// Talking to the OpenCode service on this computer.
//
// OpenCode runs one background service that every window and terminal shares;
// it serves the app, and it is where a conversation's text is produced before
// any of it is written to disk. Two endpoints are all this plugin needs:
//
//   GET /api/session?limit=N     conversations, newest activity first:
//                                title, directory, model, parentID, and
//                                time.busy / time.idle (busy > idle: working)
//   GET /api/event               every event, as server-sent events:
//                                session.text.delta / session.reasoning.delta
//                                carry the actual characters as they arrive
//
// Auth is HTTP Basic with the fixed user "opencode" and the password from the
// service file. Nothing here leaves 127.0.0.1.
import { HttpError, sleep } from "./util.mjs"
import { findService } from "./paths.mjs"

export const AUTH_USER = "opencode"

function basicAuth(password) {
  return "Basic " + Buffer.from(`${AUTH_USER}:${password}`).toString("base64")
}

// One SSE frame's data lines, joined with "\n" as the spec says.
function frameData(lines) {
  return lines.map((l) => (l.startsWith("data:") ? l.slice(5).replace(/^ /, "") : "")).join("\n")
}

export function createClient({ env = process.env, fetchImpl = fetch, timeout = 8000 } = {}) {
  let service = null
  let auth = ""

  async function discover({ force = false } = {}) {
    if (service && !force) return service
    const found = await findService(env)
    service = found
    auth = found ? basicAuth(found.password) : ""
    return service
  }

  async function request(path, { signal, method = "GET", accept = "application/json" } = {}) {
    const svc = await discover()
    if (!svc) throw new HttpError(503, "OpenCode is not running: no service file found")
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeout)
    const onAbort = () => ctl.abort()
    signal?.addEventListener?.("abort", onAbort, { once: true })
    try {
      const res = await fetchImpl(svc.url + path, {
        method,
        headers: { authorization: auth, accept },
        signal: ctl.signal
      })
      return res
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
    }
  }

  async function json(path, opts) {
    let res
    try {
      res = await request(path, opts)
    } catch (e) {
      // A refused connection means the service went away: look again next time.
      if (e?.name === "AbortError") throw new HttpError(504, "OpenCode did not answer in time")
      await discover({ force: true })
      throw new HttpError(503, "cannot reach OpenCode: " + (e?.message || e))
    }
    if (res.status === 401) {
      await discover({ force: true })
      throw new HttpError(503, "OpenCode refused the service password: it may have restarted")
    }
    if (!res.ok) throw new HttpError(res.status, `OpenCode answered ${res.status} for ${path}`)
    return res.json()
  }

  return {
    discover,
    get service() {
      return service
    },

    // {data:[session], cursor} — sessions by last activity, newest first.
    async sessions(limit = 60, opts = {}) {
      const o = await json(`/api/session?limit=${encodeURIComponent(limit)}`, opts)
      return Array.isArray(o?.data) ? o.data : []
    },

    // One conversation's newest messages, each with its content parts.
    async messages(sessionID, limit = 2, opts = {}) {
      const o = await json(`/api/session/${encodeURIComponent(sessionID)}/message?limit=${limit}`, opts)
      return Array.isArray(o?.data) ? o.data : []
    },

    // The live event stream. onEvent(frame) is called for each parsed event,
    // and onOpen once connected. Returns when the stream ends or signal aborts.
    async events({ signal, onEvent, onOpen, onError } = {}) {
      let backoff = 500
      while (!signal?.aborted) {
        let res
        try {
          res = await request("/api/event", { signal, accept: "text/event-stream" })
        } catch (e) {
          if (signal?.aborted) return
          onError?.(e)
          await discover({ force: true })
          await sleep(backoff, signal)
          backoff = Math.min(backoff * 2, 5000)
          continue
        }
        if (!res.ok || !res.body) {
          onError?.(new HttpError(res.status, `OpenCode's event stream answered ${res.status}`))
          await sleep(backoff, signal)
          backoff = Math.min(backoff * 2, 5000)
          continue
        }
        backoff = 500
        onOpen?.()
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buf = ""
        try {
          while (!signal?.aborted) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            // frames end at a blank line
            let cut
            while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
              const raw = buf.slice(0, cut)
              buf = buf.slice(cut + (buf[cut] === "\r" ? 4 : 2))
              if (!raw.trim()) continue
              const lines = raw.split(/\r?\n/)
              if (lines.every((l) => !l.startsWith("data:"))) continue
              const text = frameData(lines)
              if (!text) continue
              let ev
              try {
                ev = JSON.parse(text)
              } catch {
                continue
              }
              try {
                onEvent?.(ev)
              } catch {}
            }
          }
        } catch (e) {
          if (!signal?.aborted) onError?.(e)
        } finally {
          try {
            reader.releaseLock()
          } catch {}
        }
        if (signal?.aborted) return
        // the service restarted or dropped the stream: reconnect shortly
        await sleep(backoff, signal)
        backoff = Math.min(backoff * 2, 5000)
      }
    }
  }
}
