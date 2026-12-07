// The loopback service: who may call it, what the page gets, and the API the
// interface is built on. Every test runs against a temporary folder and a fake
// cloudflared, so nothing here reaches the network or the user's account.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect } from "node:net"
import { serve } from "../server.mjs"

const dir = import.meta.dir
const fake = join(dir, "fixtures", "fake-cloudflared.mjs")
chmodSync(fake, 0o755)

const dataDir = mkdtempSync(join(tmpdir(), "cft-api-"))
const home = mkdtempSync(join(tmpdir(), "cft-home-"))
// A cert.pem in a scratch HOME makes the service think it is signed in, so the
// tunnel commands run; the fake binary never touches the real one.
mkdirSync(join(home, ".cloudflared"), { recursive: true })
writeFileSync(join(home, ".cloudflared", "cert.pem"), "fake")
const outside = Object.fromEntries(["HOME", "CLOUDFLARED_BIN", "FAKE_CLOUDFLARED_MODE", "CLOUDFLARE_TUNNEL_DIR", "CLOUDFLARE_API_BASE"].map((k) => [k, process.env[k]]))
process.env.HOME = home
process.env.CLOUDFLARED_BIN = fake
delete process.env.CLOUDFLARE_TUNNEL_DIR
// Any request that reaches for the Cloudflare API fails at once instead of
// hanging on a real network call.
process.env.CLOUDFLARE_API_BASE = "http://127.0.0.1:9/client/v4"

let app
let base
let token

function headers() {
  return { "content-type": "application/json", "x-cft-token": token }
}

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: headers(),
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {}
  return { status: res.status, json, text }
}

beforeAll(async () => {
  app = await serve({ port: 0, directory: dataDir })
  base = `http://127.0.0.1:${app.port}`
  token = app.token
})

afterAll(async () => {
  await app?.supervisor.shutdown()
  await new Promise((r) => app?.server.close(r))
  for (const [k, v] of Object.entries(outside)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

test("the service serves its page with a token and a strict CSP", async () => {
  const res = await fetch(base + "/")
  expect(res.status).toBe(200)
  const html = await res.text()
  expect(html).toContain('meta name="cft-token"')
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
})

test("the page's own assets are served, and nothing above the app folder", async () => {
  for (const file of ["/app.js", "/app.css", "/icon.svg"]) {
    const res = await fetch(base + file)
    expect(res.status).toBe(200)
  }
  // a traversal path is refused before the file is even looked up; fetch
  // normalises dot segments, so this goes over a raw socket
  const raw = await new Promise((resolve) => {
    const sock = connect(app.port, "127.0.0.1", () => {
      // %2f survives the URL parser, so the decoded path really climbs out
      sock.write("GET /..%2f..%2fpackage.json HTTP/1.1\r\nHost: 127.0.0.1:" + app.port + "\r\nConnection: close\r\n\r\n")
    })
    let text = ""
    sock.on("data", (d) => (text += d))
    sock.on("close", () => resolve(text))
    sock.on("error", () => resolve(""))
  })
  expect(raw.split("\r\n")[0]).toContain("400")
})

test("every /api/ route needs the token the page was given", async () => {
  const none = await fetch(base + "/api/overview")
  expect(none.status).toBe(403)
  expect((await none.json()).reload).toBe(true)

  const wrong = await fetch(base + "/api/overview", { headers: { "x-cft-token": "x".repeat(64) } })
  expect(wrong.status).toBe(403)

  const query = await fetch(`${base}/api/overview?k=${token}`)
  expect(query.status).toBe(200)
})

test("a foreign Host is refused, so DNS rebinding gets nowhere", async () => {
  const res = await fetch(`${base}/api/health`, { headers: { host: "evil.example.com" } })
  expect(res.status).toBe(403)
})

test("health is open, so the page can check the service without a token", async () => {
  const res = await fetch(base + "/api/health")
  expect(res.status).toBe(200)
  expect((await res.json()).service).toBe("cloudflare-tunnel")
})

test("overview describes the machine, the plugin and the settings", async () => {
  const { status, json } = await call("GET", "/api/overview")
  expect(status).toBe(200)
  expect(json.app.port).toBe(app.port)
  expect(json.app.version).toBe("0.1.0")
  expect(json.settings.launchMode).toBe("ask")
  expect(json.settings.defaultShareMode).toBe("quick")
  expect(Array.isArray(json.shares)).toBe(true)
  expect(json.counts.shares).toBe(0)
  expect(json.cloudflared.path).toBe(fake)
})

test("settings can be changed, and a bad value is refused", async () => {
  const ok = await call("PATCH", "/api/settings", { launchMode: "auto", autoRestart: false, defaultShareMode: "custom", logRetention: 500 })
  expect(ok.status).toBe(200)
  expect(ok.json.settings.launchMode).toBe("auto")
  expect(ok.json.settings.autoRestart).toBe(false)
  expect(ok.json.settings.logRetention).toBe(500)

  const bad = await call("PATCH", "/api/settings", { defaults: { run: { protocol: "nope" } } })
  expect(bad.status).toBe(400)

  await call("PATCH", "/api/settings", { launchMode: "ask", defaultShareMode: "quick", autoRestart: true })
})

test("the API token is saved apart and never comes back whole", async () => {
  const secret = "tok_abcdefghijklmnopqrstuvwxyz"
  const saved = await call("PATCH", "/api/settings", { apiToken: secret })
  expect(saved.status).toBe(200)
  expect(saved.json.hasApiToken).toBe(true)

  const state = readFileSync(join(app.dataDir, "state.json"), "utf8")
  expect(state).not.toContain(secret)
  const secrets = readFileSync(join(app.dataDir, "secrets.json"), "utf8")
  expect(secrets).toContain(secret)

  const settings = await call("GET", "/api/settings")
  expect(settings.json.apiTokenMasked).not.toBe(secret)
  expect(settings.json.apiTokenMasked).toContain("…")

  await call("PATCH", "/api/settings", { apiToken: "" })
})

test("ports can be saved, edited, tested and deleted", async () => {
  const created = await call("POST", "/api/ports", { port: 8088, label: "site", note: "local" })
  expect(created.status).toBe(200)
  expect(created.json.port).toBe(8088)

  const dup = await call("POST", "/api/ports", { port: 8088 })
  expect(dup.status).toBe(409)

  const bad = await call("POST", "/api/ports", { port: 99999 })
  expect(bad.status).toBe(400)

  const edited = await call("PATCH", "/api/ports/8088", { label: "renamed" })
  expect(edited.json.label).toBe("renamed")

  const list = await call("GET", "/api/ports")
  expect(list.json.map((p) => p.port)).toEqual([8088])

  const removed = await call("DELETE", "/api/ports/8088")
  expect(removed.json.ok).toBe(true)
  expect((await call("GET", "/api/ports")).json).toEqual([])
})

test("a quick share gets an address from the fake cloudflared", async () => {
  const created = await call("POST", "/api/shares", { mode: "quick", target: { url: "8088" }, label: "site", start: true })
  expect(created.status).toBe(200)
  const share = created.json.share
  expect(share.mode).toBe("quick")
  expect(share.target.url).toBe("http://127.0.0.1:8088")

  // the address arrives on stderr a moment after the process starts
  let url = ""
  for (let i = 0; i < 40; i++) {
    const list = await call("GET", "/api/shares")
    const row = list.json.find((s) => s.id === share.id)
    if (row?.runtime.url) {
      url = row.runtime.url
      break
    }
    await Bun.sleep(100)
  }
  expect(url).toBe("https://fake-quick-tunnel.trycloudflare.com")

  const stopped = await call("POST", `/api/shares/${share.id}/stop`)
  expect(stopped.json.share.runtime.status).toBe("stopped")

  await call("DELETE", `/api/shares/${share.id}`)
  expect((await call("GET", "/api/shares")).json.length).toBe(0)
})

test("a quick share refuses a target cloudflared cannot serve", async () => {
  const res = await call("POST", "/api/shares", { mode: "quick", target: { url: "tcp://127.0.0.1:22" } })
  expect(res.status).toBe(400)
  expect(res.json.error).toMatch(/http/)
})

test("the autostart prompt forgets a share deleted after boot", async () => {
  const created = await call("POST", "/api/shares", { mode: "quick", target: { url: "8088" }, label: "boot", autostart: true, start: false })
  const id = created.json.share.id
  await app.supervisor.boot()
  const before = (await call("GET", "/api/overview")).json.pendingAutostart
  expect(before.map((p) => p.id)).toContain(id)

  await call("DELETE", `/api/shares/${id}`)
  expect((await call("GET", "/api/overview")).json.pendingAutostart).toEqual([])
})

test("a custom share creates its tunnel, its rule and its DNS record", async () => {
  const created = await call("POST", "/api/shares", {
    mode: "custom",
    target: { url: "http://127.0.0.1:8088" },
    hostname: "demo.example.com",
    tunnelName: "demo-tunnel",
    createDns: true,
    start: false
  })
  expect(created.status).toBe(200)
  const share = created.json.share
  expect(share.mode).toBe("custom")
  expect(share.custom.hostname).toBe("demo.example.com")
  expect(share.custom.dns).toBe("created")
  expect(share.custom.tunnelId).toBeTruthy()

  const tunnels = await call("GET", "/api/tunnels")
  const t = tunnels.json.local.find((x) => x.id === share.custom.tunnelId)
  expect(t).toBeTruthy()
  expect(t.name).toBe("demo-tunnel")
  // the share is not started, so its rule is not part of the running config
  const rules = await app.supervisor.tunnelRules(t.id)
  expect(rules.at(-1).service).toBe("http_status:404")

  await call("DELETE", `/api/shares/${share.id}`)
  await call("DELETE", `/api/tunnels/${t.id}`, { confirm: t.name })
})

test("a custom share with a bad hostname is refused before any tunnel is made", async () => {
  const res = await call("POST", "/api/shares", { mode: "custom", target: { url: "8088" }, hostname: "not a hostname", start: false })
  expect(res.status).toBe(400)
})

test("tunnel routes can be added, edited, reordered and deleted", async () => {
  const created = await call("POST", "/api/tunnels", { name: "route-test" })
  expect(created.status).toBe(200)
  const id = created.json.tunnel.id

  const a = await call("POST", `/api/tunnels/${id}/routes`, { hostname: "a.example.com", service: "8088" })
  expect(a.status).toBe(200)
  const b = await call("POST", `/api/tunnels/${id}/routes`, { hostname: "b.example.com", path: "^/api", service: "5173" })
  expect(b.status).toBe(200)

  const bad = await call("POST", `/api/tunnels/${id}/routes`, { hostname: "a.example.com", path: "([", service: "8088" })
  expect(bad.status).toBe(400)

  const edited = await call("PATCH", `/api/tunnels/${id}/routes/${a.json.id}`, { service: "https://example.com" })
  expect(edited.json.service).toBe("https://example.com")

  const reordered = await call("POST", `/api/tunnels/${id}/routes/reorder`, { order: [b.json.id, a.json.id] })
  expect(reordered.json.map((r) => r.id)).toEqual([b.json.id, a.json.id])

  const removed = await call("DELETE", `/api/tunnels/${id}/routes/${b.json.id}`)
  expect(removed.json.ok).toBe(true)

  await call("DELETE", `/api/tunnels/${id}`, { confirm: "route-test" })
})

test("a tunnel's generated config validates and names its credentials", async () => {
  const created = await call("POST", "/api/tunnels", { name: "config-test", hostname: "cfg.example.com", service: "8088" })
  const id = created.json.tunnel.id
  // the fake writes credentials to /tmp, which findCredentials will not see;
  // point the tunnel at a file that exists so the config can be built
  const cred = join(app.dataDir, "cred.json")
  writeFileSync(cred, JSON.stringify({ AccountTag: "a", TunnelSecret: "s", TunnelID: id }))
  await call("PATCH", `/api/tunnels/${id}`, { credentialsFile: cred })

  const built = await call("GET", `/api/tunnels/${id}/config`)
  expect(built.json.yaml).toContain(`tunnel: ${id}`)
  expect(built.json.yaml).toContain("credentials-file: " + cred)
  expect(built.json.yaml).toContain("hostname: cfg.example.com")

  const valid = await call("POST", `/api/tunnels/${id}/validate`)
  expect(valid.json.ok).toBe(true)

  const rule = await call("POST", `/api/tunnels/${id}/rule`, { url: "https://cfg.example.com/x" })
  expect(rule.json.ok).toBe(true)

  await call("DELETE", `/api/tunnels/${id}`, { confirm: "config-test" })
})

test("deleting a tunnel needs its name typed", async () => {
  const created = await call("POST", "/api/tunnels", { name: "guarded" })
  const id = created.json.tunnel.id
  const wrong = await call("DELETE", `/api/tunnels/${id}`, { confirm: "nope" })
  expect(wrong.status).toBe(400)
  const right = await call("DELETE", `/api/tunnels/${id}`, { confirm: "guarded" })
  expect(right.json.ok).toBe(true)
})

test("tunnel tokens are masked unless explicitly asked for", async () => {
  const created = await call("POST", "/api/tunnels", { name: "token-test" })
  const id = created.json.tunnel.id
  const tokenRes = await call("GET", `/api/tunnels/${id}/token`)
  expect(tokenRes.json.token).toBeTruthy()
  expect(tokenRes.json.source).toBe("cloudflare")

  const saved = await call("PUT", `/api/tunnels/${id}/token`, { token: "eyJhIjoiZmFrZS10b2tlbiIsInQiOiJmYWtlIn0=" })
  expect(saved.json.saved).toBe(true)
  const again = await call("GET", `/api/tunnels/${id}/token`)
  expect(again.json.source).toBe("saved")

  await call("DELETE", `/api/tunnels/${id}`, { confirm: "token-test" })
})

test("private routes and virtual networks are listed from the CLI", async () => {
  const created = await call("POST", "/api/tunnels", { name: "net-test" })
  const tunnelId = created.json.tunnel.id

  const routes = await call("GET", "/api/private-routes?live=1")
  expect(routes.status).toBe(200)
  expect(routes.json.rows[0].cidr).toBe("10.0.0.0/24")

  const vnets = await call("GET", "/api/vnets?live=1")
  expect(vnets.json.rows[0].name).toBe("default")

  const added = await call("POST", "/api/private-routes", { cidr: "192.168.1.0/24", tunnelId, comment: "lab" })
  expect(added.status).toBe(200)

  const bad = await call("POST", "/api/private-routes", { cidr: "nope", tunnelId })
  expect(bad.status).toBe(400)

  const noTunnel = await call("POST", "/api/private-routes", { cidr: "10.9.0.0/16", tunnelId: "missing" })
  expect(noTunnel.status).toBe(400)

  await call("DELETE", `/api/tunnels/${tunnelId}`, { confirm: "net-test" })
})

test("the API token routes answer clearly when no token is saved", async () => {
  const zones = await call("GET", "/api/zones")
  expect(zones.status).toBe(400)
  expect(zones.json.error).toMatch(/API token/)
})

test("diagnostics run the CLI and report what it said", async () => {
  const diag = await call("POST", "/api/diagnostics/diag", {})
  expect(diag.status).toBe(200)
  expect(diag.json.text).toContain("Diagnostic report")
})

test("an unknown endpoint is a 404, and a wrong method on a known one is a 405", async () => {
  expect((await call("GET", "/api/nope")).status).toBe(404)
  expect((await call("PUT", "/api/overview")).status).toBe(405)
})

test("a request body over the limit is refused", async () => {
  const big = { pad: "x".repeat(2 * 1024 * 1024) }
  const res = await fetch(base + "/api/ports", { method: "POST", headers: headers(), body: JSON.stringify(big) }).catch((e) => ({ status: 413, text: async () => e.message }))
  expect([413, 500]).toContain(res.status)
})

test("reset wipes the plugin's own state", async () => {
  await call("POST", "/api/ports", { port: 1234 })
  const res = await call("POST", "/api/reset", { confirm: "reset" })
  expect(res.json.ok).toBe(true)
  expect((await call("GET", "/api/ports")).json).toEqual([])
  expect(existsSync(join(app.dataDir, "state.json"))).toBe(true)
})
