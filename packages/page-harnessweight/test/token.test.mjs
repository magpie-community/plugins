// plugins#1813: after a host swap the page holds a token the service no
// longer has. It loads itself again once for the new one, and doesn't loop on
// a token that stays refused. The page's own scripts run, in a frame whose
// storage throws as magpie's sandboxed one does, against real copies of the
// service.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHandler } from "../service.mjs"
import { openPage } from "../../../scripts/fake-page.mjs"

const app = (file) => readFileSync(new URL(`../app/${file}`, import.meta.url), "utf8")
// the page is ES modules: the two it imports become plain scripts, and app.js
// runs in an async function for its top-level await
const strip = (source) => source.replace(/^import .*$/gm, "").replace(/^export /gm, "")
const scripts = [
  strip(app("i18n.mjs")),
  strip(app("explain.js")),
  `(async () => {\n${strip(app("app.js"))}\n})().catch((e) => { window.pageError = e })`,
]

async function copy(dir, port = 0) {
  const srv = createServer()
  await new Promise((r) => srv.listen(port, "127.0.0.1", r))
  const at = srv.address().port
  srv.on("request", createHandler({ port: at, usageLog: join(dir, "usage.jsonl"), dataDir: dir, gatewayUrl: "http://127.0.0.1:9" }))
  return { port: at, close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections() }) }
}

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "al-token-"))
  await writeFile(join(dir, "usage.jsonl"), JSON.stringify({ t: new Date().toISOString(), agent: "dsh", model: "m", status: 200, in: 1, cache_read: 9, out: 2 }) + "\n")
  return dir
}

async function open(url, answers, token) {
  if (token === undefined) {
    const html = await (await fetch(url)).text()
    token = /name="harnessweight-token" content="([^"]+)"/.exec(html)?.[1]
  }
  const page = openPage({
    url,
    scripts,
    meta: { "harnessweight-token": token },
    fetch: async (u, init) => {
      // Node's fetch keeps the connection to the copy that went away and
      // fails on its reset or close; a browser sends the request again on a
      // new one (plugins#1934)
      const res = await fetch(u, init).catch((e) => {
        if (!["ECONNRESET", "UND_ERR_SOCKET"].includes(e?.cause?.code)) throw e
        return fetch(u, init)
      })
      if (new URL(u).pathname === "/api/summary") answers.push(res.status)
      return res
    },
  })
  await page.settle()
  assert.deepEqual(page.errors, [])
  return page
}

test("a page served by a copy that went away loads itself again for the new token", async (t) => {
  const dir = await fixture()
  let svc = await copy(dir)
  t.after(() => svc.close())
  const port = svc.port
  const url = `http://127.0.0.1:${port}/?theme=dark&lang=en`
  const answers = []
  const page = await open(url, answers)
  assert.deepEqual(answers, [200])
  assert.deepEqual(page.replaced, [])

  await svc.close()
  svc = await copy(dir, port)
  await page.fire("periods", "click", { target: { closest: () => ({ dataset: { period: "30d" } }) } })
  assert.deepEqual(answers, [200, 403])
  assert.equal(page.replaced.length, 1, "the page loads itself again")
  const next = new URL(page.replaced[0])
  assert.equal(next.searchParams.get("theme"), "dark", "the address keeps what the launcher sent")
  assert.ok(next.searchParams.has("reauth"))
  assert.equal(page.reloads, 0)

  const again = await open(next.href, answers)
  assert.deepEqual(answers, [200, 403, 200], "the new document carries the new token")
  assert.deepEqual(again.replaced, [])

  // a later swap recovers too: this document's token was let in
  await svc.close()
  svc = await copy(dir, port)
  await again.fire("periods", "click", { target: { closest: () => ({ dataset: { period: "30d" } }) } })
  assert.equal(again.replaced.length, 1)
})

test("a token that stays refused shows the error instead of reloading again", async (t) => {
  const dir = await fixture()
  const svc = await copy(dir)
  t.after(() => svc.close())
  const answers = []
  const url = `http://127.0.0.1:${svc.port}/?lang=en`
  const stuck = await open(`${url}&reauth=1`, answers, "not-the-token")
  await stuck.fire("periods", "click", { target: { closest: () => ({ dataset: { period: "30d" } }) } })
  await stuck.settle()
  assert.deepEqual(answers, [403, 403])
  assert.deepEqual(stuck.replaced, [], "no reload loop")
  assert.equal(stuck.reloads, 0)

  // the first refusal of a document that no reload brought does reload
  const fresh = await open(url, answers, "not-the-token")
  assert.equal(fresh.replaced.length, 1)
})
