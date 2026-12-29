import assert from "node:assert/strict"
import { getTuringToken, attachTuringToken, getTuringStatus } from "../turing-token.mjs"

const status0 = getTuringStatus()
assert.ok(status0.sdkDir, "Local SDK not found. Run npm run setup-shim first.")

const t0 = Date.now()
const [tok1, tok2] = await Promise.all([getTuringToken(), getTuringToken()])
const coldMs = Date.now() - t0
assert.ok(
  tok1.startsWith("v3:") && tok1.length >= 1000,
  `Self-test failed (${getTuringStatus().lastError?.split(":")[0] || "invalid or missing token"}, length=${tok1.length})`,
)
assert.ok(tok1 === tok2, "Single-flight dedupe should return identical token")

const t1 = Date.now()
const tok3 = await getTuringToken()
const warmMs = Date.now() - t1
assert.ok(tok3 === tok1, "Warm cache should return identical token")
assert.ok(warmMs < 50, `Expected instant cache hit, got ${warmMs}ms`)

// CN Headers object: attaches X-Device-Token and strips X-Machine-ID / X-Session-ID
const cnHeaders = new Headers({ "X-Machine-ID": "old-mid", "X-Session-ID": "old-sid" })
assert.equal(await attachTuringToken({ ai: false }, cnHeaders, { source: "oauth" }), true)
assert.ok(cnHeaders.get("X-Device-Token") === tok1, "Missing device header")
assert.equal(cnHeaders.has("X-Machine-ID"), false)
assert.equal(cnHeaders.has("X-Session-ID"), false)

// Plain object headers: case-insensitive strip
const cnObj = { "x-machine-id": "old-mid", "X-Session-ID": "old-sid", Accept: "application/json" }
assert.equal(await attachTuringToken({ ai: false }, cnObj, { source: "oauth" }), true)
assert.ok(cnObj["X-Device-Token"] === tok1, "Missing device header")
assert.equal("x-machine-id" in cnObj, false)
assert.equal("X-Session-ID" in cnObj, false)

// Intl strict guard
const intlHeaders = new Headers({ "X-Machine-ID": "keep-mid" })
assert.equal(await attachTuringToken({ ai: true }, intlHeaders, { source: "oauth" }), false)
assert.equal(intlHeaders.has("X-Device-Token"), false)
assert.equal(intlHeaders.get("X-Machine-ID"), "keep-mid")

console.log(JSON.stringify({
  ok: true,
  platform: process.platform,
  mode: status0.mode,
  tokenLen: tok1.length,
  coldMs,
  warmMs,
}))
