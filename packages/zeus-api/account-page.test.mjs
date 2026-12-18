import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import pkg from "./package.json"

const source = path => readFileSync(new URL(path, import.meta.url), "utf8")
const { magpie } = pkg

test("provider panel and sidebar do not request account access or replace host pages", () => {
  expect(magpie.name).toBe("magpie-zeus")
  expect(magpie.permissions ?? []).toEqual([])
  expect(magpie.page.replaces).toBeUndefined()
  expect(magpie.page.titles.zh).toContain("添加账号")
  expect(magpie.panels.map(p => p.slot)).toEqual(["provider"])
  expect(magpie.panels[0].titles.zh).toBe("添加官方账号")
  expect(magpie.icon).toStartWith("data:image/")
  expect(pkg.files).toContain("page")
  for (const page of [magpie.page, ...magpie.panels]) {
    const html = source(page.file)
    expect(html).toContain('_magpie/bridge.js')
    expect(html).toContain('src="app.js"')
    expect(html).not.toMatch(/<(form|input|iframe|textarea|a)\b|contenteditable|https?:\/\//i)
  }
})

test("only local instructions and explicit clipboard writes are used for subscriptions", () => {
  const script = source("page/app.js")
  expect(script).not.toMatch(/\.read\(|\.readText\(|\.options\b|\.innerHTML|localStorage|sessionStorage|fetch\(|sendBeacon|WebSocket|postMessage|window\.open/)
  expect(script).toContain("navigator.clipboard.writeText(value)")
  expect(script).toContain("ChatGPT API")
  expect(script).toContain("封号风险")
  expect(script).toContain("添加另一个密钥")
  expect(script).toContain("重新获取模型")
  expect(script).toContain("bridge.openPlugin(grokPackage)")
  expect(source("opencode.mjs")).not.toMatch(/child_process|spawn\(|Bun\.spawn|process\.env|console\.|magpie accounts/)
})
