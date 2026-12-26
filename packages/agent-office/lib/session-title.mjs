// Pure session-title reader shared by host hooks and tests. Reads only its file argument.
import { readFileSync } from "node:fs"
import { zstdDecompressSync } from "node:zlib"

function botNameFromSessionTitle(title) {
  return String(title || "").replace(/\s+·\s+.*$/, "").trim().slice(0, 80)
}

function titleFromLines(text) {
  for (const line of text.split("\n")) {
    if (!line.includes("title")) continue
    let ev
    try { ev = JSON.parse(line) } catch { continue }
    const t = ev?.type === "session/title" ? ev?.data?.title : (ev?.type === "session" ? (ev?.data?.title || ev.title) : "")
    if (typeof t === "string" && t.trim()) return botNameFromSessionTitle(t)
  }
  return ""
}

function zstdDecompressOne(buf) {
  if (typeof Bun !== "undefined" && Bun.zstdDecompressSync) return Buffer.from(Bun.zstdDecompressSync(buf)).toString("utf8")
  return zstdDecompressSync(buf).toString("utf8")
}

export function readSessionTitle(file) {
  const raw = readFileSync(file)
  if (!file.endsWith(".zstd")) return titleFromLines(raw.subarray(0, 524288).toString("utf8"))
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  let off = raw.indexOf(magic, 0)
  let frames = 0
  while (off >= 0 && off < raw.length && frames < 12) {
    const next = raw.indexOf(magic, off + 4)
    const end = next > off ? next : raw.length
    const slice = raw.subarray(off, end)
    off = next
    frames++
    try {
      const name = titleFromLines(zstdDecompressOne(slice))
      if (name) return name
    } catch {}
  }
  return ""
}
