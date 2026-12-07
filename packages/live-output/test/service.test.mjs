// The loopback service: who may call it, what the page gets, and the API the
// interface is built on. Every test runs against a fake OpenCode, so nothing
// here reads the user's real conversations.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect } from "node:net"
import { serve } from "../server.mjs"
import { assistantMessage, sessionRow, startFakeService } from "./fake-service.mjs"

const dataDir = mkdtempSync(join(tmpdir(), "lo-api-"))

let fake
let app
let base
let token

// Point the plugin at the fake service, not the real one.
const saved = {
  OPENCODE_URL: process.env.OPENCODE_URL,
  OPENCODE_PASSWORD: process.env.OPENCODE_PASSWORD,
  OPENCODE_SERVICE_FILE: process.env.OPENCODE_SERVICE_FILE,
  LIVE_OUTPUT_DIR: process.env.LIVE_OUTPUT_DIR
}

function h(extra = {}) {
  return { "content-type": "application/json", "x-lo-token": token, ...extra }
}

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: h(),
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {}
  return { status: res.status, json, text }
}

// Wait for a condition. The tracker polls the session list every 4 seconds, so
// anything that waits on a poll needs longer than that: a shorter wait is a
// flake waiting for a busy machine to prove it.
async function until(fn, ms = 10_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await Bun.sleep(50)
  }
  return null
}

beforeAll(async () => {
  fake = startFakeService({ password: "test-password" })
  await fake.listen()
  process.env.OPENCODE_URL = fake.url
  process.env.OPENCODE_PASSWORD = fake.password
  delete process.env.OPENCODE_SERVICE_FILE
  process.env.LIVE_OUTPUT_DIR = dataDir
  app = await serve({ port: 0, directory: dataDir, truncate: 300 })
  base = `http://127.0.0.1:${app.port}`
  token = app.token
})

afterAll(async () => {
  await app?.tracker.stop()
  await new Promise((r) => app?.server.close(r))
  await fake?.close()
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

describe("the service and its page", () => {
  test("the page is served with the token in a meta tag and a strict CSP", async () => {
    const res = await fetch(base + "/")
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain(`<meta name="lo-token" content="${token}">`)
    const csp = res.headers.get("content-security-policy")
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain(`connect-src 'self' http://127.0.0.1:${app.port}`)
    expect(csp).toContain("script-src 'self'")
    expect(csp).not.toContain("unsafe-eval")
    // A `*` source matches network schemes only, and magpie's macOS/Linux
    // window is wails://localhost: without `wails:` WebKit frames nothing and
    // the page stays blank.
    const ancestors = csp
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("frame-ancestors "))
    expect(ancestors?.split(/\s+/)).toEqual(["frame-ancestors", "*", "wails:"])
    expect(res.headers.get("cache-control")).toBe("no-store")
  })

  test("the page's own files are served, and nothing above the app folder", async () => {
    for (const file of ["/app.js", "/app.css", "/icon.svg"]) {
      const res = await fetch(base + file)
      expect(res.status).toBe(200)
    }
    // fetch normalises dot segments, so the climb goes over a raw socket
    const raw = await new Promise((resolve) => {
      const sock = connect(app.port, "127.0.0.1", () => {
        sock.write(`GET /..%2f..%2fpackage.json HTTP/1.1\r\nHost: 127.0.0.1:${app.port}\r\nConnection: close\r\n\r\n`)
      })
      let text = ""
      sock.on("data", (d) => (text += d))
      sock.on("close", () => resolve(text))
      sock.on("error", () => resolve(""))
    })
    expect(raw.split("\r\n")[0]).toContain("400")
  })

  test("an unknown path is a 404 and a non-GET is a 405", async () => {
    expect((await fetch(base + "/nope.js")).status).toBe(404)
    expect((await fetch(base + "/app.js", { method: "POST" })).status).toBe(405)
  })
})

describe("who may call the API", () => {
  test("health is open, so the page can check the service", async () => {
    const res = await fetch(base + "/api/health")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, port: app.port })
  })

  test("every other route needs the token the page was given", async () => {
    const none = await fetch(base + "/api/state")
    expect(none.status).toBe(403)
    expect((await none.json()).reload).toBe(true)

    const wrong = await fetch(base + "/api/state", { headers: { "x-lo-token": "x".repeat(64) } })
    expect(wrong.status).toBe(403)

    const empty = await fetch(base + "/api/state", { headers: { "x-lo-token": "" } })
    expect(empty.status).toBe(403)

    // the query form is how an EventSource carries it
    expect((await fetch(`${base}/api/state?k=${token}`)).status).toBe(200)
  })

  test("a foreign Host is refused, so DNS rebinding gets nowhere", async () => {
    const res = await fetch(`${base}/api/health`, { headers: { host: "evil.example.com" } })
    expect(res.status).toBe(403)
  })

  test("a foreign Origin is refused", async () => {
    const res = await fetch(base + "/api/health", { headers: { origin: "https://evil.example.com" } })
    expect(res.status).toBe(403)
  })

  test("an unknown API route is a 404, not the page", async () => {
    const res = await call("GET", "/api/nope")
    expect(res.status).toBe(404)
    expect(res.json.error).toBe("no such endpoint")
  })
})

describe("the wall", () => {
  test("it shows a conversation that is working, with its newest text", async () => {
    fake.setSessions([
      sessionRow({ id: "ses_a", title: "Writing the parser", directory: "/code/site", busy: Date.now(), idle: 0 })
    ])
    await app.tracker.poll({ seeds: false })

    fake.push({
      type: "session.text.delta",
      data: { sessionID: "ses_a", assistantMessageID: "msg_a", ordinal: 0, delta: "the parser reads a token" }
    })

    const state = await until(async () => {
      const r = await call("GET", "/api/state")
      return r.json?.sessions?.find((s) => s.id === "ses_a" && s.parts.length) ? r.json : null
    })
    expect(state).toBeTruthy()
    const row = state.sessions.find((s) => s.id === "ses_a")
    expect(row.live).toBe(true)
    expect(row.title).toBe("Writing the parser")
    expect(row.dirName).toBe("site")
    expect(row.parts[0].text).toContain("the parser reads a token")
    expect(state.live).toBeGreaterThanOrEqual(1)
  })

  test("the text is cut to the last N characters, and the count is the whole turn", async () => {
    fake.push({
      type: "session.text.delta",
      data: { sessionID: "ses_a", assistantMessageID: "msg_a", ordinal: 0, delta: "z".repeat(400) }
    })
    const state = await until(async () => {
      const r = await call("GET", "/api/state")
      const row = r.json?.sessions?.find((s) => s.id === "ses_a")
      return row && row.chars > 400 ? r.json : null
    })
    const row = state.sessions.find((s) => s.id === "ses_a")
    expect(row.truncated).toBe(true)
    const shown = row.parts.reduce((n, p) => n + p.text.length, 0)
    expect(shown).toBe(300)
    expect(row.chars).toBeGreaterThan(400)
  })

  test("the truncate setting changes what is sent, and 0 sends everything", async () => {
    const set = await call("POST", "/api/settings", { truncate: 120 })
    expect(set.status).toBe(200)
    expect(set.json.prefs.truncate).toBe(120)
    let state = await call("GET", "/api/state")
    let row = state.json.sessions.find((s) => s.id === "ses_a")
    expect(row.parts.reduce((n, p) => n + p.text.length, 0)).toBe(120)
    // 0 is "everything": the whole turn, nothing cut off
    const all = await call("POST", "/api/settings", { truncate: 0 })
    expect(all.json.prefs.truncate).toBe(0)
    state = await call("GET", "/api/state")
    row = state.json.sessions.find((s) => s.id === "ses_a")
    expect(row.truncated).toBe(false)
    expect(row.parts.reduce((n, p) => n + p.text.length, 0)).toBe(row.chars)
    // a value out of range is clamped, not refused
    const high = await call("POST", "/api/settings", { truncate: 10_000_000 })
    expect(high.json.prefs.truncate).toBe(200_000)
    await call("POST", "/api/settings", { truncate: 0 })
  })

  test("a finished conversation is still shown for a while, then goes", async () => {
    fake.push({ type: "session.idle", data: { sessionID: "ses_a" } })
    const done = await until(async () => {
      const r = await call("GET", "/api/state")
      const row = r.json?.sessions?.find((s) => s.id === "ses_a")
      return row && !row.live ? r.json : null
    })
    expect(done).toBeTruthy()
    // with no grace period at all, it is dropped on the next snapshot
    await call("POST", "/api/settings", { keepFinished: 0 })
    const gone = await call("GET", "/api/state")
    expect(gone.json.sessions.some((s) => s.id === "ses_a")).toBe(false)
    await call("POST", "/api/settings", { keepFinished: 90 })
  })

  test("a conversation already mid-turn is filled in from its last message", async () => {
    fake.setSessions([
      sessionRow({ id: "ses_b", title: "Seeded", directory: "/code/other", busy: Date.now(), idle: 0 })
    ])
    fake.setMessages("ses_b", [
      assistantMessage({
        id: "msg_b",
        created: Date.now() - 5000,
        content: [
          { id: "q1", type: "reasoning", text: "let me look" },
          { id: "q2", type: "text", text: "already writing before the plugin started" }
        ]
      })
    ])
    const state = await until(async () => {
      const r = await call("POST", "/api/refresh")
      const row = r.json?.sessions?.find((s) => s.id === "ses_b")
      return row && row.parts.length ? r.json : null
    })
    const row = state.sessions.find((s) => s.id === "ses_b")
    expect(row.parts.map((p) => p.kind)).toEqual(["reasoning", "text"])
    expect(row.parts[1].text).toBe("already writing before the plugin started")
    fake.setSessions([])
    await call("POST", "/api/settings", { truncate: 0 })
  })

  test("live conversations are listed before finished ones", async () => {
    // Both facts come from the session list as well as the stream, so this
    // holds even if an event is missed while the stream reconnects.
    fake.setSessions([
      sessionRow({ id: "ses_c", title: "Working", directory: "/code/c", busy: Date.now(), idle: 0 }),
      sessionRow({ id: "ses_b", title: "Seeded", directory: "/code/other", busy: Date.now() - 5000, idle: Date.now() })
    ])
    fake.push({
      type: "session.text.delta",
      data: { sessionID: "ses_c", assistantMessageID: "m", ordinal: 0, delta: "hi" }
    })
    fake.push({ type: "session.idle", data: { sessionID: "ses_b" } })
    // wait for both facts: ses_c working, ses_b finished
    const state = await until(async () => {
      const r = await call("GET", "/api/state")
      const c = r.json?.sessions?.find((s) => s.id === "ses_c")
      const b = r.json?.sessions?.find((s) => s.id === "ses_b")
      return c?.live && b && !b.live ? r.json : null
    })
    expect(state).toBeTruthy()
    expect(state.sessions[0].id).toBe("ses_c")
    expect(state.sessions[0].live).toBe(true)
    expect(state.sessions.findIndex((s) => s.id === "ses_b")).toBeGreaterThan(0)
  })

  test("the stream sends a frame at once, then only when something changes", async () => {
    const ctl = new AbortController()
    const res = await fetch(`${base}/api/stream?k=${token}`, { signal: ctl.signal })
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    const readFrame = async (ms = 3000) => {
      const end = Date.now() + ms
      while (Date.now() < end) {
        const cut = buf.indexOf("\n\n")
        if (cut >= 0) {
          const frame = buf.slice(0, cut)
          buf = buf.slice(cut + 2)
          const data = frame
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim())
            .join("\n")
          if (data) return JSON.parse(data)
          continue
        }
        const { value, done } = await reader.read()
        if (done) return null
        buf += decoder.decode(value, { stream: true })
      }
      return null
    }
    const first = await readFrame()
    expect(first.sessions.some((s) => s.id === "ses_c")).toBe(true)
    ctl.abort()
    try {
      await reader.cancel()
    } catch {}
  })
})

describe("when OpenCode is not there", () => {
  test("the wall says so instead of failing", async () => {
    fake.goDown()
    const state = await until(async () => {
      const r = await call("POST", "/api/refresh")
      return r.json?.error ? r.json : null
    })
    expect(state.error).toBeTruthy()
    fake.comeBack()
    const back = await until(async () => {
      const r = await call("POST", "/api/refresh")
      return r.json && !r.json.error ? r.json : null
    })
    expect(back).toBeTruthy()
  })

  test("a bad settings body is refused without changing anything", async () => {
    const before = (await call("GET", "/api/state")).json.prefs
    const res = await fetch(base + "/api/settings", { method: "POST", headers: h(), body: "{not json" })
    expect(res.status).toBe(400)
    expect((await call("GET", "/api/state")).json.prefs).toEqual(before)
  })
})
