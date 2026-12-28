// Which Bun.serve calls leave their address to Bun's default.
//
// Bun.serve({ port: 0 }) with no hostname listens on every address. On
// macOS another listener may still bind 127.0.0.1 on that same port (with
// SO_REUSEADDR, as Go, Node and Bun listeners set it), and the more specific
// bind then takes every connection to 127.0.0.1. A neighbour that freed a
// port and listens on it again (a freePort helper, another session's suite)
// does exactly that when the kernel handed the freed port to the fake in
// between: the test's requests reach the neighbour, and read
// Malformed_HTTP_Response, a hang, or a check-in "failed" (plugins#2155,
// #2473, #2543, #2544). A fake bound to 127.0.0.1 itself refuses that bind.
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

const SKIP_DIRS = new Set(["node_modules", "dist", ".git"])
const EXT = /\.(mjs|cjs|js|ts)$/

// sourceFiles lists the repo's script files under packages/ and scripts/,
// built bundles (dist) and installed modules left out.
export function sourceFiles(root) {
  const out = []
  const walk = (dir) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name)) walk(join(dir, d.name))
      } else if (EXT.test(d.name)) out.push(join(dir, d.name))
    }
  }
  for (const top of ["packages", "scripts"]) walk(join(root, top))
  return out.map((f) => relative(root, f)).sort()
}

// topKeys are the keys written at the top level of the object literal that
// starts at src[open] ("{"): `key:`, `"key":`, a shorthand `key,` /
// `key }`, a method `key(`. Strings, template literals and comments are skipped. A spread
// (`...x`) is listed as "...".
export function topKeys(src, open) {
  const keys = []
  let depth = 0
  let i = open
  let expectKey = false
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === "/" && src[i + 1] === "/") { i = src.indexOf("\n", i); if (i < 0) break; continue }
    if (c === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i + 2) + 1; if (i <= 0) break; continue }
    if (c === '"' || c === "'" || c === "`") {
      const start = i + 1
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++
      // a quoted key: "hostname": …
      if (depth === 1 && expectKey) { keys.push(src.slice(start, i)); expectKey = false }
      continue
    }
    if (c === "{" || c === "(" || c === "[") {
      depth++
      if (depth === 1) expectKey = true
      continue
    }
    if (c === "}" || c === ")" || c === "]") {
      depth--
      if (depth === 0) break
      continue
    }
    if (depth !== 1) continue
    if (c === ",") { expectKey = true; continue }
    if (!expectKey || /\s/.test(c)) continue
    if (src.startsWith("...", i)) { keys.push("..."); expectKey = false; continue }
    const m = /^(?:async\s+|get\s+|set\s+)?\*?\s*([A-Za-z_$][\w$]*)/.exec(src.slice(i, i + 80))
    if (m) {
      keys.push(m[1])
      i += m[0].length - 1
    }
    expectKey = false
  }
  return keys
}

// unhosted lists "file:line" for each Bun.serve({ ... }) in the files whose
// options name neither hostname nor a unix socket.
export function unhosted(root, files = sourceFiles(root)) {
  const out = []
  for (const f of files) {
    const src = readFileSync(join(root, f), "utf8")
    const re = /Bun\.serve\(\s*\{/g
    let m
    while ((m = re.exec(src))) {
      // a comment that names the call is not one
      const lineStart = src.lastIndexOf("\n", m.index) + 1
      if (/^\s*(\/\/|\*|\/\*)/.test(src.slice(lineStart, m.index))) continue
      const keys = topKeys(src, m.index + m[0].length - 1)
      if (keys.includes("hostname") || keys.includes("unix")) continue
      out.push(`${f}:${src.slice(0, m.index).split("\n").length}`)
    }
  }
  return out
}
