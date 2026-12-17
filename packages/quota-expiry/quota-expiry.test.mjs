import { expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import { startServer } from "./server.mjs"

const dir = import.meta.dir
const page = join(dir, "page")
const read = (file) => readFileSync(join(page, file), "utf8")
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))

test("declares a community page and a loopback service", () => {
  expect(pkg.name).toBe("@magpie-community/page-quota-expiry")
  expect(pkg.magpie.permissions).toEqual([])
  expect(pkg.magpie.page.file).toBe("page/boot.html")
  expect(pkg.magpie.page.service).toEqual({ port: 3518, option: "port" })
  expect(pkg.files).toContain("server.mjs")
  expect(pkg.files).toContain("page")
})

test("page files stay local and use no inline script", () => {
  for (const file of ["boot.html", "index.html"]) {
    const html = read(file)
    for (const match of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
      expect(match[1]).toMatch(/\ssrc="/)
      expect(match[2].trim()).toBe("")
    }
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const ref = match[1]
      if (ref.startsWith("_magpie/")) continue
      expect(ref).not.toMatch(/^(?:[a-z]+:|\/|\.\.)/i)
      expect(readdirSync(page)).toContain(ref)
    }
  }
  expect(readdirSync(page)).not.toContain("data.js")
})

test("page reads only its token-protected local API, by a relative address", () => {
  const app = read("app.js")
  expect(app).toContain('fetch(force ? "api/data?refresh=1" : "api/data"')
  expect(app).toContain('"x-page-token"')
  expect(app).not.toMatch(/\bXMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/)
})

test("service reads the gateway alone: no sign-in, no vendor", () => {
  const server = readFileSync(join(dir, "server.mjs"), "utf8")
  expect(server).not.toMatch(/plugin-auth\.json|Cloud-IDE-JWT|api\.trae\.cn|packagesOf|_internal/)
  expect(server).toContain("/v1/magpie/quotas")
  // the only outbound requests are the gateway's quotas and the loopback
  // ping that lets a new instance reuse a port an old one still holds
  const calls = server.match(/\bfetch\(/g) || []
  expect(calls).toHaveLength(2)
  expect(server).toContain('/api/ping')
})

function raw(running, { method = "GET", path = "/", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port: running.port,
      method,
      path,
      headers,
    }, (res) => {
      const chunks = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("service injects a per-start token, refuses it without the header, and sets a CSP", async () => {
  const running = await startServer({ port: 0 })
  try {
    const origin = `http://127.0.0.1:${running.port}`
    const response = await fetch(`${origin}/`)
    expect(response.status).toBe(200)
    const csp = response.headers.get("content-security-policy")
    // the sandboxed frame's origin is opaque, so the service's own address
    // must be named in connect-src (WebKit refuses 'self' there)
    expect(csp).toContain(`http://127.0.0.1:${running.port}`)
    expect(csp).toContain("connect-src")
    expect(csp).not.toContain("frame-ancestors *")
    const html = await response.text()
    expect(html).toMatch(/name="magpie-quota-key" content="[a-f0-9]{64}"/)
    expect(html).not.toContain("__MAGPIE_QUOTA_EXPIRY_KEY__")

    const unauthorized = await fetch(`${origin}/api/data`)
    expect(unauthorized.status).toBe(401)

    const badHost = await raw(running, { headers: { host: "example.com" } })
    expect(badHost.status).toBe(403)
    // the wrong port on an otherwise allowed host is refused too
    const badPort = await raw(running, { headers: { host: `127.0.0.1:${running.port + 1}` } })
    expect(badPort.status).toBe(403)
  } finally {
    await running.close()
  }
})

test("a sandboxed frame's preflight and Origin: null read work; other origins do not", async () => {
  const running = await startServer({ port: 0 })
  try {
    const token = /name="magpie-quota-key" content="([a-f0-9]{64})"/.exec((await raw(running)).body)?.[1]
    expect(token).toBeTruthy()

    const preflight = await raw(running, {
      method: "OPTIONS",
      path: "/api/data",
      headers: { origin: "null", "access-control-request-method": "GET", "access-control-request-headers": "x-page-token" },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers["access-control-allow-origin"]).toBe("null")
    expect(preflight.headers["access-control-allow-headers"]).toContain("x-page-token")

    const allowed = await raw(running, { path: "/api/data", headers: { origin: "null", "x-page-token": token } })
    expect(allowed.status).toBe(200)
    expect(allowed.headers["access-control-allow-origin"]).toBe("null")

    const evil = await raw(running, { path: "/api/data", headers: { origin: "https://evil.example", "x-page-token": token } })
    expect(evil.status).toBe(403)
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined()

    // the HTML carries the token: it is never readable cross-origin
    const pageRead = await raw(running, { path: "/", headers: { origin: "https://evil.example" } })
    expect(pageRead.status).toBe(403)
    expect(pageRead.headers["access-control-allow-origin"]).toBeUndefined()
  } finally {
    await running.close()
  }
})

test("/api/data with a valid token reads the gateway's quotas", async () => {
  const { createServer } = await import("node:http")
  const gateway = createServer((req, res) => {
    if (req.url === "/v1/magpie/quotas") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ data: [{ provider: "trae-cn", user: "ann", windows: [{ name: "Credits", used: 25, amount: 100, limit: 400, unit: "credits" }] }] }))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((r) => gateway.listen(0, "127.0.0.1", r))
  const old = process.env.MAGPIE_ADDR
  process.env.MAGPIE_ADDR = `127.0.0.1:${gateway.address().port}`
  const running = await startServer({ port: 0 })
  try {
    const token = /name="magpie-quota-key" content="([a-f0-9]{64})"/.exec((await raw(running)).body)?.[1]
    const res = await raw(running, { path: "/api/data", headers: { origin: "null", "x-page-token": token } })
    expect(res.status).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.error).toBeNull()
    expect(body.accounts).toHaveLength(1)
    expect(body.accounts[0].provider).toBe("trae-cn")
    expect(body.accounts[0].windows[0].name).toBe("Credits")
    // no token, no data
    const noToken = await raw(running, { path: "/api/data", headers: { origin: "null" } })
    expect(noToken.status).toBe(401)
  } finally {
    if (old === undefined) delete process.env.MAGPIE_ADDR
    else process.env.MAGPIE_ADDR = old
    await running.close()
    await new Promise((r) => gateway.close(r))
  }
})

test("frame-ancestors allows Magpie's desktop window on every platform", async () => {
  const running = await startServer({ port: 0 })
  try {
    const csp = (await raw(running)).headers["content-security-policy"]
    expect(csp).toContain("http://wails.localhost:*")
    expect(csp).toContain("wails:")
  } finally {
    await running.close()
  }
})

test("a reused port: close() resolves promptly while the old instance still listens", async () => {
  const first = await startServer({ port: 0 })
  const port = first.port
  const second = await startServer({ port })
  try {
    expect(second.reused).toBe(true)
    expect(second.port).toBe(port)
    const closed = await Promise.race([
      second.close().then(() => "closed"),
      new Promise((r) => setTimeout(() => r("hung"), 2000)),
    ])
    expect(closed).toBe("closed")
  } finally {
    await first.close()
  }
})
