// 页面包的检查：不声明权限、不读 magpie 数据、不发请求，文案中英齐全，桥在自家脚本之前加载。
// 跑：bun test
import { expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const dir = import.meta.dir
const page = join(dir, "page")
const read = (f) => readFileSync(join(page, f), "utf8")
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))

// strings.js 是普通脚本，按页面加载它的方式跑一遍
const scope = {}
new Function("globalThis", read("strings.js"))(scope)
const TEXT = scope.VibeAStockText

test("declares no permissions and reads nothing", () => {
  expect(pkg.magpie.permissions).toEqual([])
  for (const f of readdirSync(page).filter((name) => name.endsWith(".js"))) {
    const src = read(f)
    // 没有 magpie.read，也就没有它能碰到的数据
    expect(src).not.toMatch(/\bmagpie\.read\(/)
    // 框的 CSP 本来就禁网，脚本里也不该出现这些入口
    expect(src).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/)
  }
})

test("loads the bridge before its own script", () => {
  const html = read("index.html")
  const bridge = html.indexOf('src="_magpie/bridge.js"')
  const own = html.indexOf('src="page.js"')
  expect(bridge).toBeGreaterThan(-1)
  expect(own).toBeGreaterThan(bridge)
})

test("no inline scripts or styles", () => {
  const html = read("index.html")
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/)
  expect(html).not.toMatch(/<style/)
})

test("every string the page asks for exists in both languages", () => {
  const html = read("index.html")
  const keys = new Set([...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]))
  expect(keys.size).toBeGreaterThan(0)
  for (const key of keys) {
    expect(TEXT.zh[key], `zh is missing ${key}`).toBeTruthy()
    expect(TEXT.en[key], `en is missing ${key}`).toBeTruthy()
  }
})

test("no model name is baked in, and the address is shown as the default", () => {
  const html = read("index.html")
  expect(html).not.toMatch(/auto\/|codex\/|kimi-code/)
  expect(html).toContain("127.0.0.1:3425/v1")
})
