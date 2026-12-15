// Parse JSON with comments and trailing commas (OpenCode's opencode.jsonc).

export function stripJsonc(text) {
  const s = String(text ?? "").replace(/^﻿/, "")
  let out = ""
  let i = 0
  let inString = false
  let escaped = false
  while (i < s.length) {
    const c = s[i]
    if (inString) {
      out += c
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === '"') inString = false
      i++
      continue
    }
    if (c === '"') {
      inString = true
      out += c
      i++
      continue
    }
    if (c === "/" && s[i + 1] === "/") {
      i += 2
      while (i < s.length && s[i] !== "\n") i++
      continue
    }
    if (c === "/" && s[i + 1] === "*") {
      i += 2
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) {
        if (s[i] === "\n") out += "\n"
        i++
      }
      i += 2
      continue
    }
    out += c
    i++
  }
  // Drop commas that sit right before a closing bracket or brace.
  let cleaned = ""
  inString = false
  escaped = false
  for (let j = 0; j < out.length; j++) {
    const c = out[j]
    if (inString) {
      cleaned += c
      if (escaped) escaped = false
      else if (c === "\\") escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      cleaned += c
      continue
    }
    if (c === ",") {
      let k = j + 1
      while (k < out.length && /\s/.test(out[k])) k++
      if (out[k] === "}" || out[k] === "]") continue
    }
    cleaned += c
  }
  return cleaned
}

export function parseJsonc(text) {
  const raw = String(text ?? "").replace(/^﻿/, "")
  try {
    return JSON.parse(raw)
  } catch {
    return JSON.parse(stripJsonc(raw))
  }
}
