// A Bun without node:sqlite (1.3.9) resolves every literal import() in a
// file it runs as its entry point, the Node-only fallback in openDB too, and
// then fails to load the file (plugins#2374). The name is joined at run time.
import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"

test("openDB's Node fallback names node:sqlite at run time, not as a literal import", () => {
  const source = readFileSync(new URL("./index.mjs", import.meta.url), "utf8")
  expect(/import\s*\(\s*["'`]node:sqlite["'`]\s*\)/.test(source)).toBe(false)
  expect(/from\s+["']node:sqlite["']/.test(source)).toBe(false)
})
