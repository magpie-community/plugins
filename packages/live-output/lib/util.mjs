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
// 字 counts once; a lone surrogate is never split in half. Walked from the end
// rather than through Array.from: this runs on every frame of a live wall, and
// a conversation's kept text can be tens of thousands of characters.
export function tailChars(text, n) {
  const s = String(text ?? "")
  if (!Number.isFinite(n) || n <= 0) return ""
  if (s.length <= n) return s
  let i = s.length
  let count = 0
  while (i > 0 && count < n) {
    const c = s.charCodeAt(i - 1)
    // a low surrogate that pairs with the code unit before it is one character
    if (c >= 0xdc00 && c <= 0xdfff && i >= 2) {
      const high = s.charCodeAt(i - 2)
      if (high >= 0xd800 && high <= 0xdbff) i--
    }
    i--
    count++
  }
  return s.slice(i)
}

// Characters (code points) in a string, without building an array of them.
export function charCount(text) {
  const s = String(text ?? "")
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const low = s.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) i++
    }
    n++
  }
  return n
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
