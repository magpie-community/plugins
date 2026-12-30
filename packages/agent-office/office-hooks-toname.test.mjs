import { test, expect } from "bun:test"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zstdCompressSync, zstdDecompressSync } from "node:zlib"
import { readSessionTitle } from "./lib/session-title.mjs"

const mkFrame = (obj) => zstdCompressSync(Buffer.from(JSON.stringify(obj) + "\n", "utf8"))

test("readSessionTitle finds session/title in later zstd frames (not only frame 1) and skips corrupt frames", () => {
  const dir = mkdtempSync(join(tmpdir(), "office-toname-zstd-"))
  try {
    const good = join(dir, "session.v4.jsonl.zstd")
    const f1 = mkFrame({ type: "session", id: "session-abc123", time: 1 })
    const f2 = mkFrame({ type: "user/message", data: { content: "hello" }, time: 2 })
    const f3 = mkFrame({ type: "session/title", data: { title: "安全审计 · 企微AI销售助手开发群" }, time: 3 })
    writeFileSync(good, Buffer.concat([f1, f2, f3]))
    expect(readSessionTitle(good)).toBe("安全审计")

    const withBad = join(dir, "session-bad.jsonl.zstd")
    // frame 2 corrupt bytes between valid magic headers -> skipped via try/catch, frame 3 still found
    writeFileSync(withBad, Buffer.concat([f1, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3]), f3]))
    expect(readSessionTitle(withBad)).toBe("安全审计")

    const none = join(dir, "session-none.jsonl.zstd")
    writeFileSync(none, Buffer.concat([f1, f2]))
    expect(readSessionTitle(none)).toBe("")

    // verify multi-frame concatenation sanity via zlib
    expect(zstdDecompressSync(f1).toString("utf8")).toContain("session-abc123")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
