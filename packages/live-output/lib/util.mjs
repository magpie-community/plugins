// Small things every part of the plugin shares: errors with a status, the
// error text a page can show, a constant-time token check, the MIME types the
// app folder uses, and cutting text by characters rather than bytes so a
// Chinese sentence loses one 字 per character and not one third of one.
import { timingSafeEqual } from "node:crypto"

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.name = "HttpError"
    this.status = status
    Object.assign(this, extra)
  }
}

export function errText(e) {
  if (e instanceof Error) return e.message || String(e)
  return String(e ?? "unknown error")
}

export function nowIso(t = Date.now()) {
  return new Date(t).toISOString()
}

export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener?.("abort", done)
      resolve()
    }
    signal?.addEventListener?.("abort", done, { once: true })
  })
}

// A token from a header or ?k=: equal, non-empty, compared in constant time.
export function tokenOK(got, want) {
  const a = Buffer.from(String(got ?? ""))
  const b = Buffer.from(String(want ?? ""))
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

// The last n characters of text. "Character" is a code point, so an emoji or a
// 字 counts once; a lone surrogate is never split in half.
export function tailChars(text, n) {
  const s = String(text ?? "")
  if (!Number.isFinite(n) || n <= 0) return ""
  const chars = Array.from(s)
  if (chars.length <= n) return s
  return chars.slice(chars.length - n).join("")
}

export function charCount(text) {
  return Array.from(String(text ?? "")).length
}

// One line, for a tool's input in a card's title.
export function oneLine(text, max = 240) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim()
  return s.length > max ? s.slice(0, max - 1) + "…" : s
}

export function mimeOf(file) {
  const ext = String(file).slice(String(file).lastIndexOf(".")).toLowerCase()
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".mjs": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".ico": "image/x-icon",
      ".woff2": "font/woff2",
      ".map": "application/json; charset=utf-8"
    }[ext] || "application/octet-stream"
  )
}

// The folder a path lives in, as a card shows it: /Users/me/code/site → site.
export function baseName(dir) {
  const s = String(dir ?? "").replace(/[/\\]+$/, "")
  const cut = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"))
  return cut >= 0 ? s.slice(cut + 1) : s
}

export function intIn(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}
