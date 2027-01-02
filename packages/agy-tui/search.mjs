// Native agy search_web step output parsing for agy-tui.
// Mirrors pagesOfSearchWeb / searchedFor from packages/agy-cli/index.mjs so
// agy's own search_web step outputs become Magpie search cards and usage counts.
import fs from "node:fs"
import path from "node:path"

const PAGE_TEXT_CHARS = 600
const CITED_TEXT_CHARS = 150

function plainLine(line) {
  const cells = /^\s*\|.*\|\s*$/.test(line)
    ? line.trim().slice(1, -1).split("|").map((c) => c.trim()).filter(Boolean)
    : null
  if (cells && cells.every((c) => /^:?-+:?$/.test(c))) return ""
  return (cells ? cells.join(" · ") : line)
    .replace(/\[\d+\]/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/(^|\s)\*(\S[^*]*\S|\S)\*(?=\s|[.,;:!?)]|$)/g, "$1$2")
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim()
}

export function searchedFor(output) {
  return (
    /^The search for "(.*)" returned /m.exec(String(output ?? ""))?.[1] ??
    /^The search for "([\s\S]*?)" returned the following summary:/m.exec(String(output ?? ""))?.[1] ??
    ""
  )
}

export function pagesOfSearchWeb(output, count) {
  const s = String(output ?? "").replace(/\r\n?/g, "\n")
  const at = s.lastIndexOf("\nSources:\n")
  if (at < 0) return []
  const head = s.slice(0, at)
  const said = head.match(/returned the following summary:\n/)
  const summary = (said ? head.slice(said.index + said[0].length) : head).trim()
  const pages = []
  const byN = new Map()
  for (const line of s.slice(at + "\nSources:\n".length).split("\n")) {
    const m = line.trim().match(/^\[(\d+)\]\s*\[(.*)\]\((\S+)\)$/)
    if (!m || byN.has(m[1])) continue
    const page = { title: m[2].trim() || m[3], url: m[3], lines: [] }
    byN.set(m[1], page)
    pages.push(page)
  }
  const lines = []
  let code = false
  for (const raw of summary.split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) { code = !code; continue }
    if (code) continue
    const text = plainLine(raw)
    if (!text) continue
    const ns = new Set([...raw.matchAll(/\[(\d+)\]/g)].map((m) => m[1]).filter((n) => byN.has(n)))
    lines.push({ at: lines.length, text, ns })
    for (const n of ns) byN.get(n).lines.push(lines.at(-1))
  }
  const cited = lines.some((l) => l.ns.size)
  const limit = Number.isInteger(Number(count)) && Number(count) > 0 ? Number(count) : pages.length
  const out = pages.slice(0, limit).map(({ title, url, lines: own }) => {
    const kept = []
    let used = 0
    for (const l of [...own].sort((a, b) => a.ns.size - b.ns.size || a.at - b.at)) {
      if (kept.length && used + l.text.length > PAGE_TEXT_CHARS) continue
      if (kept.some((k) => k.text === l.text)) continue
      kept.push(l)
      used += l.text.length + 1
    }
    return { title, url, text: kept.sort((a, b) => a.at - b.at).map((l) => l.text).join("\n") }
  })
  if (!cited && out.length) out[0].text = lines.map((l) => l.text).join("\n").slice(0, PAGE_TEXT_CHARS * 2)
  return out
}

export function existingSteps(brain, id) {
  if (!brain || !id) return new Set()
  const dir = path.join(brain, id, ".system_generated", "steps")
  try {
    return new Set(fs.readdirSync(dir))
  } catch {
    return new Set()
  }
}

// readSearchSteps returns newly completed search_web step outputs for
// conversation id in ascending step order, adding each consumed step to skip.
// read keeps what an output that isn't a search looked like (size and time),
// so that a long tool result isn't read again on every poll of its turn.
export function readSearchSteps(brain, id, { skip = new Set(), since = 0, read = new Map() } = {}) {
  if (!brain || !id) return []
  const dir = path.join(brain, id, ".system_generated", "steps")
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const ordered = names
    .filter((name) => /^\d+$/.test(name) && !skip.has(name))
    .sort((a, b) => Number(a) - Number(b))
  const found = []
  for (const name of ordered) {
    const file = path.join(dir, name, "output.txt")
    let stat
    try { stat = fs.statSync(file) } catch { continue }
    if (since && stat.mtimeMs < since) continue
    const looks = `${stat.size} ${stat.mtimeMs}`
    if (read.get(name) === looks) continue
    let text = ""
    try { text = fs.readFileSync(file, "utf8") } catch { continue }
    if (!/^The search for [\s\S]*? returned /m.test(text) || !text.includes("\nSources:\n")) {
      read.set(name, looks)
      continue
    }
    read.delete(name)
    skip.add(name)
    const query = searchedFor(text).trim()
    const hits = pagesOfSearchWeb(text).map((p) => ({
      title: p.title,
      url: p.url,
      ...(p.text ? { cited_text: p.text.slice(0, CITED_TEXT_CHARS) } : {}),
    }))
    found.push({ step: name, query, hits })
  }
  return found
}

export function formatSearchCard(entry) {
  return {
    query: String(entry?.query ?? ""),
    hits: Array.isArray(entry?.hits) ? entry.hits : [],
  }
}
