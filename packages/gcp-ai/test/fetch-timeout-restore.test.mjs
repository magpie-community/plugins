import "./network.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { promisify } from "node:util"
import { guardedFetch } from "./network.mjs"
import { restoreFetchAfterEach } from "./restore-fetch.mjs"

restoreFetchAfterEach()

const execFileAsync = promisify(execFile)

test("guardedFetch stays installed and permits loopback HTTP requests", async () => {
  assert.equal(globalThis.fetch, guardedFetch)
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const { port } = server.address()
    const response = await globalThis.fetch(`http://127.0.0.1:${port}/`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test("a timed-out userinfo fetch stub is restored before later tests and files run (#2064)", { timeout: 15000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "vertex-fetch-timeout-"))
  const home = join(dir, "home")
  await mkdir(home, { recursive: true })
  const networkUrl = new URL("./network.mjs", import.meta.url).href
  const restoreUrl = new URL("./restore-fetch.mjs", import.meta.url).href
  const firstFile = join(dir, "01-gcp-timeout.test.mjs")
  const secondFile = join(dir, "02-later-pkg.test.mjs")
  try {
    await writeFile(firstFile, `
import ${JSON.stringify(networkUrl)}
import assert from "node:assert/strict"
import test from "node:test"
import { guardedFetch } from ${JSON.stringify(networkUrl)}
import { restoreFetchAfterEach } from ${JSON.stringify(restoreUrl)}

restoreFetchAfterEach()

test("ADC userinfo stub times out before finally", { timeout: 40 }, async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    assert.equal(url, "https://openidconnect.googleapis.com/v1/userinfo")
    return { ok: true, json: async () => ({ email: "user@example.com", sub: "google-user-1" }) }
  }
  try {
    await new Promise(() => {})
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("later test in the same file sees guardedFetch", () => {
  assert.equal(globalThis.fetch, guardedFetch)
  console.log("SAME_FILE_RESTORED_OK")
})
`)
    await writeFile(secondFile, `
import assert from "node:assert/strict"
import http from "node:http"
import test from "node:test"
import { guardedFetch } from ${JSON.stringify(networkUrl)}

test("later package test fetches its own loopback server without hitting the userinfo stub", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const { port } = server.address()
    const response = await globalThis.fetch(\`http://127.0.0.1:\${port}/\`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true })
    assert.equal(globalThis.fetch, guardedFetch)
    console.log("NEXT_FILE_LOOPBACK_OK")
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
`)
    const args = process.versions.bun
      ? ["test", firstFile, secondFile]
      : ["--test", "--test-isolation=none", firstFile, secondFile]
    let code = 0
    let stdout = ""
    let stderr = ""
    try {
      const res = await execFileAsync(process.execPath, args, {
        cwd: dir,
        timeout: 12000,
        env: { ...process.env, HOME: home, USERPROFILE: home },
      })
      stdout = res.stdout
      stderr = res.stderr
    } catch (error) {
      code = typeof error?.code === "number" ? error.code : 1
      stdout = String(error?.stdout ?? "")
      stderr = String(error?.stderr ?? "")
    }
    const output = `${stdout}\n${stderr}`
    assert.notEqual(code, 0, "the timed-out fixture test itself must fail")
    assert.doesNotMatch(output, /openidconnect\.googleapis\.com\/v1\/userinfo/, output)
    assert.match(output, /SAME_FILE_RESTORED_OK/, output)
    assert.match(output, /NEXT_FILE_LOOPBACK_OK/, output)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
