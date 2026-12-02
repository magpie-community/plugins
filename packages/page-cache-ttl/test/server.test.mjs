import test from "node:test"
import assert from "node:assert/strict"
import { createServer, request } from "node:http"
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { createHandler, pageCsp, startServer } from "../server.mjs"

const at = (seconds) => new Date(Date.UTC(2026, 10, 1, 0, 0, seconds)).toISOString()

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "cache-ttl-test-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const usageFile = path.join(dir, "usage.jsonl")
  const rows = [
    { t: at(0), provider: "anthropic", providerAccount: "a", model: "claude-sonnet-4", session: "s", in: 1000, cache_write: 1000, status: 200 },
    { t: at(60), provider: "anthropic", providerAccount: "a", model: "claude-sonnet-4", session: "s", in: 100, cache_read: 1900, status: 200 },
    { t: at(360), provider: "anthropic", providerAccount: "a", model: "claude-sonnet-4", session: "s", in: 0, cache_write: 2000, status: 200 },
  ]
  await writeFile(usageFile, rows.map((row) => JSON.stringify(row)).join("\n") + "\nnot-json\n")
  return usageFile
}

async function serve(t, usageFile) {
  const token = "cache-ttl-test-token"
  const handler = createHandler({ usageFile, token, port: 0, now: new Date(at(360)) })
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return { token, base: `http://127.0.0.1:${server.address().port}` }
}

test("summary requires the page token", async (t) => {
  const usageFile = await fixture(t)
  const { base } = await serve(t, usageFile)
  const response = await fetch(base + "/api/summary")
  assert.equal(response.status, 403)
})

test("a token in the URL is not accepted", async (t) => {
  const usageFile = await fixture(t)
  const { token, base } = await serve(t, usageFile)
  const response = await fetch(base + `/api/summary?days=1&k=${encodeURIComponent(token)}`)
  assert.equal(response.status, 403)
})

test("summary analyzes the usage ledger and keeps parse failures visible", async (t) => {
  const usageFile = await fixture(t)
  const { token, base } = await serve(t, usageFile)
  const response = await fetch(base + "/api/summary?days=1", { headers: { "x-cache-ttl-token": token } })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.groups.length, 1)
  assert.equal(body.groups[0].observed.lowerSeconds, 60)
  assert.equal(body.groups[0].observed.upperSeconds, 300)
  assert.equal(body.groups[0].profile.id, "anthropic")
  assert.equal(body.groups[0].profile.mechanism, "explicit")
  assert.equal(body.source.parseErrors, 1)
  assert.equal(body.source.usageFile, usageFile)
})

test("rejects a Host header that is not this loopback service", async (t) => {
  const usageFile = await fixture(t)
  const { token, base } = await serve(t, usageFile)
  const status = await new Promise((resolve, reject) => {
    const req = request(base + "/api/summary", { headers: { "x-cache-ttl-token": token, host: "evil.example" } }, (res) => {
      res.resume()
      res.on("end", () => resolve(res.statusCode))
    })
    req.on("error", reject)
    req.end()
  })
  assert.equal(status, 403)
})

test("summary sees rows appended after the server starts", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cache-ttl-clock-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const usageFile = path.join(dir, "usage.jsonl")
  let clock = new Date(at(300)).getTime()
  const base = { provider: "anthropic", providerAccount: "a", model: "claude-sonnet-4", session: "s", status: 200 }
  await writeFile(usageFile, JSON.stringify({ ...base, t: at(0), in: 1000, cache_write: 1000 }) + "\n")
  const server = createServer(createHandler({ usageFile, token: "cache-ttl-test-token", port: 0, now: () => clock }))
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  clock = new Date(at(360)).getTime()
  await appendFile(usageFile, JSON.stringify({ ...base, t: at(360), in: 100, cache_read: 1900 }) + "\n")

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/summary?days=1`, { headers: { "x-cache-ttl-token": "cache-ttl-test-token" } })
  const body = await response.json()
  assert.equal(body.totals.usableRows, 2)
  assert.equal(body.totals.hitPairs, 1)
})

test("filtered summary recomputes every displayed total", async (t) => {
  const usageFile = await fixture(t)
  await appendFile(usageFile, JSON.stringify({ t: at(120), provider: "openai", model: "gpt-test", session: "s", in: 100, cache_read: 50, status: 200 }) + "\n")
  const { token, base } = await serve(t, usageFile)
  const response = await fetch(base + "/api/summary?days=1&provider=openai", { headers: { "x-cache-ttl-token": token } })
  const body = await response.json()

  assert.equal(body.groups.length, 1)
  assert.equal(body.totals.groups, 1)
  assert.equal(body.totals.usableRows, 1)
  assert.equal(body.totals.hitPairs, 0)
  assert.equal(body.totals.missPairs, 0)
})

test("rejects cross-origin reads", async (t) => {
  const usageFile = await fixture(t)
  const { token, base } = await serve(t, usageFile)
  const response = await fetch(base + "/api/summary", { headers: { "x-cache-ttl-token": token, origin: "https://evil.example" } })
  assert.equal(response.status, 403)
})

test("rejects encoded path traversal", async (t) => {
  const usageFile = await fixture(t)
  const { token, base } = await serve(t, usageFile)
  const status = await new Promise((resolve, reject) => {
    const req = request(base + "/%2e%2e%2f%2e%2e%2fetc%2fpasswd", { headers: { "x-cache-ttl-token": token } }, (res) => {
      res.resume()
      res.on("end", () => resolve(res.statusCode))
    })
    req.on("error", reject)
    req.end()
  })
  assert.ok(status === 400 || status === 404)
})

test("a missing usage file is an empty, visible state", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cache-ttl-missing-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { token, base } = await serve(t, path.join(dir, "missing.jsonl"))
  const response = await fetch(base + "/api/summary?days=1", { headers: { "x-cache-ttl-token": token } })
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.source.exists, false)
  assert.deepEqual(body.groups, [])
})

test("keepalive settings need the page token and are saved beside usage.jsonl", async (t) => {
  const usageFile = await fixture(t)
  const { token, base } = await serve(t, usageFile)
  const anonymous = await fetch(base + "/api/keepalive")
  assert.equal(anonymous.status, 403)

  const initial = await fetch(base + "/api/keepalive", { headers: { "x-cache-ttl-token": token } })
  const before = await initial.json()
  assert.equal(before.settings.enabled, false)
  assert.equal(before.status, null)

  const saved = await fetch(base + "/api/keepalive", {
    method: "POST",
    headers: { "x-cache-ttl-token": token, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, providers: { anthropic: false, deepseek: true }, maxPings: 3 }),
  })
  assert.equal(saved.status, 200)
  const body = await saved.json()
  assert.equal(body.settings.enabled, true)
  assert.equal(body.settings.providers.anthropic, false)
  assert.equal(body.settings.maxPings, 3)
  const file = path.join(path.dirname(usageFile), "cache-keepalive.json")
  const stored = JSON.parse(await readFile(file, "utf8"))
  assert.equal(stored.enabled, true)
  assert.equal(stored.providers.anthropic, false)
})

test("the summary writes the observed ranges for the keepalive", async (t) => {
  const usageFile = await fixture(t)
  const { token, base } = await serve(t, usageFile)
  const response = await fetch(base + "/api/summary?days=1", { headers: { "x-cache-ttl-token": token } })
  assert.equal(response.status, 200)
  const observed = JSON.parse(await readFile(path.join(path.dirname(usageFile), "cache-ttl-observed.json"), "utf8"))
  assert.ok(Array.isArray(observed.entries))
  assert.equal(observed.entries[0].provider, "anthropic")
  assert.equal(observed.entries[0].status, "range")
  assert.ok(!JSON.stringify(observed).includes("account-a"))
})

test("startServer can bind an ephemeral port for tests", async (t) => {
  const usageFile = await fixture(t)
  const started = startServer({ port: 0, usageFile, token: "cache-ttl-test-token" })
  t.after(() => new Promise((resolve) => started.server.close(resolve)))
  const port = await started.ready
  assert.ok(port > 0)
  assert.notEqual(port, 3497)
})

test("health is anonymous and the page receives the token", async (t) => {
  const usageFile = await fixture(t)
  const { token, base } = await serve(t, usageFile)
  const health = await fetch(base + "/api/health")
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { ok: true, service: "cache-ttl", usageFileExists: true })

  const page = await fetch(base + "/")
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /cache-ttl-token/)
  assert.ok(html.includes(token))
  assert.match(html, /href="style.css"/)
  assert.match(html, /src="app.js"/)

  const appJs = await fetch(base + "/app.js")
  assert.equal(appJs.status, 200)
  assert.equal(appJs.headers.get("access-control-allow-origin"), "*")
})

test("the page's policy names its loopback origin, which a sandboxed WebKit frame needs", async (t) => {
  const directives = Object.fromEntries(
    pageCsp(3497).split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/)
      return [name, sources.join(" ")]
    }),
  )
  for (const name of ["script-src", "style-src", "img-src", "font-src", "connect-src"]) {
    assert.match(directives[name], /http:\/\/127\.0\.0\.1:3497/)
    assert.match(directives[name], /http:\/\/localhost:3497/)
  }
  assert.match(pageCsp(0), /connect-src[^;]*http:\/\/127\.0\.0\.1:\*/)
  const usageFile = await fixture(t)
  const { base } = await serve(t, usageFile)
  const page = await fetch(base + "/")
  assert.match(page.headers.get("content-security-policy"), /connect-src[^;]*http:\/\/127\.0\.0\.1:3497/)
})
