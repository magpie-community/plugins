import test from "node:test"
import assert from "node:assert/strict"

import { resolveServiceBase } from "../page/client.mjs"

test("resolves Magpie's relative service path against the page URL", () => {
  assert.equal(resolveServiceBase("_magpie/service/", "https://magpie.example/_magpie/plugin/token/index.html", 3497).href, "https://magpie.example/_magpie/plugin/token/_magpie/service/")
})

test("keeps an absolute service URL", () => {
  assert.equal(resolveServiceBase("http://127.0.0.1:3497/", "https://magpie.example/", 3497).href, "http://127.0.0.1:3497/")
})

test("falls back to the configured loopback port", () => {
  assert.equal(resolveServiceBase("", "https://magpie.example/", 3497).href, "http://127.0.0.1:3497/")
})
