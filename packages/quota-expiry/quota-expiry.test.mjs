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

test("page reads only its token-protected local API", () => {
  const app = read("app.js")
  expect(app).toContain('fetch(force ? "/api/data?refresh=1" : "/api/data"')
  expect(app).toContain('"x-page-token"')
  expect(app).not.toMatch(/\bXMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/)
})

test("service reads the gateway alone: no sign-in, no vendor", () => {
  const server = readFileSync(join(dir, "server.mjs"), "utf8")
  expect(server).not.toMatch(/plugin-auth\.json|Cloud-IDE-JWT|api\.trae\.cn|packagesOf|_internal/)
  expect(server).toContain("/v1/magpie/quotas")
  // one fetch, to the gateway's quotas: nothing else leaves the machine
  expect(server.match(/\bfetch\(/g)).toHaveLength(1)
})

test("service injects a per-start token, refuses it without the header, and sets a CSP", async () => {
  const running = await startServer({ port: 0 })
  try {
    const origin = `http://127.0.0.1:${running.port}`
    const response = await fetch(`${origin}/`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-security-policy")).toContain("connect-src 'self'")
    const html = await response.text()
    expect(html).toMatch(/name="magpie-quota-key" content="[a-f0-9]{64}"/)
    expect(html).not.toContain("__MAGPIE_QUOTA_EXPIRY_KEY__")

    const unauthorized = await fetch(`${origin}/api/data`)
    expect(unauthorized.status).toBe(401)

    const badHost = await new Promise((resolve, reject) => {
      const req = request({
        host: "127.0.0.1",
        port: running.port,
        path: "/",
        headers: { host: "example.com" },
      }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on("error", reject)
      req.end()
    })
    expect(badHost).toBe(403)
  } finally {
    await running.close()
  }
})
