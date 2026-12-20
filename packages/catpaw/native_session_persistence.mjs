// Optional on-disk continuity for the fork's native conversation table.
//
// Only idle resumable states (awaiting tool results or completed final answer)
// are persisted. An in-flight stream is never saved. The file contains native
// message/prompt/tool metadata and SHA-256 token fingerprints, never the raw
// OAuth token. It lives inside the plugin data directory with owner-only mode
// where supported. Every I/O failure is non-fatal: the worker continues with
// its in-memory table (and the normal stateless round fallback).
import fs from "node:fs"
import path from "node:path"

const FILE_NAME = ".catpaw-native-sessions.json"

export function createNativeSessionPersistence(directory) {
  if (typeof directory !== "string" || !directory) return null
  const file = path.join(directory, FILE_NAME)
  return {
    file,
    load() {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
        if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.sessions)) return []
        return parsed.sessions
      } catch { return [] }
    },
    save(sessions) {
      try {
        fs.mkdirSync(directory, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), sessions }), { encoding: "utf8", mode: 0o600 })
        fs.renameSync(tmp, file)
        try { fs.chmodSync(file, 0o600) } catch {}
        return true
      } catch { return false }
    },
  }
}
