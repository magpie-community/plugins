import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const dir = join(import.meta.dirname, "..")
const pageDir = join(dir, "page")
const appDir = join(dir, "app")
const read = (base, file) => readFileSync(join(base, file), "utf8")
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))

test("the package registers a page and asks for no bridge reads", () => {
  assert.equal(pkg.name, "@magpie-community/page-cache-ttl")
  assert.equal(pkg.magpie.page.file, "page/index.html")
  assert.ok(existsSync(join(dir, pkg.magpie.page.file)))
  assert.ok(existsSync(join(dir, pkg.magpie.page.icon)))
  assert.deepEqual(pkg.magpie.permissions ?? [], [])
})

test("the launcher reads nothing of magpie and reaches no network", () => {
  for (const file of readdirSync(pageDir).filter((name) => name.endsWith(".js"))) {
    const source = read(pageDir, file)
    assert.doesNotMatch(source, /magpie\.read\(/)
    assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/)
  }
})

test("the launcher navigates instead of probing", () => {
  const boot = read(pageDir, "boot.js")
  assert.match(boot, /window\.magpie\?\.service/)
  assert.match(boot, /location\.replace/)
})

test("the declared port is the one the page falls back to", () => {
  const boot = read(pageDir, "boot.js")
  const declared = pkg.magpie.page.service.port
  assert.equal(pkg.magpie.options.port, declared)
  assert.match(boot, new RegExp(`let port = ${declared}`))
})

test("the page is its own dedicated surface", () => {
  const html = read(appDir, "index.html")
  assert.match(html, /id="vendors"/)
  assert.match(html, /id="keepalive"/)
  assert.match(html, /id="groups"/)
  assert.match(html, /id="days"/)
  assert.match(html, /src="app.js"/)
  assert.match(html, /href="style.css"/)
})

test("the page states what it reads and does not read", () => {
  const html = read(appDir, "index.html")
  const app = read(appDir, "app.js")
  assert.match(html, /data-i18n="privacy"/)
  assert.match(app, /Reads usage\.jsonl only/)
  assert.match(app, /transcripts or credentials/)
})

test("the package declares the gateway hook that keeps a cache warm", () => {
  assert.equal(pkg.magpie.hooks, "./cache-keepalive.hooks.mjs")
  const hook = read(dir, "cache-keepalive.hooks.mjs")
  assert.match(hook, /export async function onRequest/)
  assert.match(hook, /export async function onResponse/)
  assert.doesNotMatch(hook, /writeFileSync|appendFileSync|createWriteStream/)
})

test("plugin metadata speaks Chinese and English", () => {
  assert.equal(pkg.magpie.name, "Cache TTL")
  assert.equal(pkg.magpie.page.titles.zh, "Cache TTL")
  assert.match(pkg.magpie.summary.zh, /缓存/)
  assert.match(pkg.magpie.summary.en, /cache/i)
  const readme = read(dir, "README.md")
  assert.match(readme, /magpie plugin add @magpie-community\/page-cache-ttl/)
  assert.match(readme, /## 中文说明/)
})
