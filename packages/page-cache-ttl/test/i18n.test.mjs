import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const dir = join(import.meta.dirname, "..")
const app = readFileSync(join(dir, "app", "app.js"), "utf8")
const html = readFileSync(join(dir, "app", "index.html"), "utf8")

function dictionary(name) {
  const start = app.indexOf(`${name}: {`)
  assert.ok(start >= 0, `no ${name} dictionary`)
  const end = app.indexOf("\n  },", start)
  assert.ok(end > start, `${name} dictionary has no end`)
  const block = app.slice(start, end)
  const keys = new Set([...block.matchAll(/(?:\n|,\s*)\s*([a-z][A-Za-z0-9_]*):\s*"/g)].map((match) => match[1]))
  return keys
}

test("every word exists in both languages", () => {
  const en = dictionary("en")
  const zh = dictionary("zh")
  assert.ok(en.size > 40)
  assert.deepEqual([...en].sort(), [...zh].sort())
})

test("every data-i18n key in the markup is translated", () => {
  const en = dictionary("en")
  for (const match of html.matchAll(/data-i18n="([^"]+)"/g)) assert.ok(en.has(match[1]), `${match[1]} is missing`)
})

test("every t() key used by the page is translated", () => {
  const en = dictionary("en")
  for (const match of app.matchAll(/\bt\("([^"]+)"\)/g)) assert.ok(en.has(match[1]), `${match[1]} is missing`)
})

test("the page declares its own language", () => {
  assert.match(app, /document\.documentElement\.lang = lang === "zh" \? "zh-CN" : "en"/)
})

test("the markup carries no prose a second language would need", () => {
  assert.doesNotMatch(html, /[一-鿿]/)
})

test("Chinese in the script sits inside the Chinese dictionary only", () => {
  const zhStart = app.indexOf("zh: {")
  const zhEnd = app.indexOf("\n  },", zhStart)
  const outside = app.slice(0, zhStart) + app.slice(zhEnd)
  assert.doesNotMatch(outside, /[一-鿿]/)
})
