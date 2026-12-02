import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { readUsageFile } from "../lib/usage.mjs"

test("drops rows outside the requested period while reading", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cache-ttl-window-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, "usage.jsonl")
  await writeFile(file, [
    JSON.stringify({ t: "2026-10-01T00:00:00Z", provider: "anthropic", model: "claude-sonnet-4", session: "s", in: 10 }),
    JSON.stringify({ t: "2026-11-01T00:00:00Z", provider: "anthropic", model: "claude-sonnet-4", session: "s", in: 20 }),
  ].join("\n"))

  const result = await readUsageFile(file, { since: Date.parse("2026-10-15T00:00:00Z"), now: Date.parse("2026-11-02T00:00:00Z") })
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].in, 20)
})

test("projects only cache-analysis fields and parses a final line without newline", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "cache-ttl-usage-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, "usage.jsonl")
  await writeFile(file, [
    JSON.stringify({ t: "2026-11-01T00:00:00Z", provider: "openrouter", model: "claude-sonnet-4", upstream: "Anthropic", session: "s", in: 10, cache_read: 2, body: "PRIVATE" }),
    "not-json",
    JSON.stringify({ t: "2026-11-01T00:01:00Z", provider: "openai", model: "gpt-test", session: "s", in: 20, cache_write: 3 }),
  ].join("\n"))

  const result = await readUsageFile(file)
  assert.equal(result.rows.length, 2)
  assert.equal(result.parseErrors, 1)
  assert.equal(result.rows[0].cache_read, 2)
  assert.equal(result.rows[0].upstream, "Anthropic")
  assert.equal(result.rows[0].body, undefined)
  assert.equal(result.rows[1].cache_write, 3)
})
