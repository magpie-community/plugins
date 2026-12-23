import { test } from "bun:test"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createScanner, ZSTD_MAX } from "./lib/scan.mjs"

test("the default zstd cap is 64 MiB and the scanner enforces it", () => {
  assert.equal(ZSTD_MAX, 64 * 1024 * 1024)
  const root = mkdtempSync(join(tmpdir(), "agent-office-zstd-"))
  try {
    const dir = join(root, "sessions", "workspace", "session-test")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "session.v4.jsonl.zstd")
    const compressed = Bun.zstdCompressSync(randomBytes(2048))
    writeFileSync(file, compressed)
    assert.ok(compressed.length > 1024)
    const source = { agent: "dsh", kind: "dsh", root: join(root, "sessions"), depth: 2, match: (n) => n === "session.v4.jsonl.zstd" }
    assert.equal(createScanner({ sources: [source], zstdMax: 1024 }).scan().length, 0)
    const included = createScanner({ sources: [source] }).scan()
    assert.equal(included.length, 1)
    assert.equal(included[0].id, "session-test")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
