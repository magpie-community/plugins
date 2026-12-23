// Builds changes.json for the `dist` branch: each package's versions, newest
// first, with what changed in each, which magpie's Plugins page shows under
// an update's "What's new" and a plugin's "Changelog" (plugins#1736).
//   node scripts/changes.mjs <file>    (run in a full clone: it reads git log)
// changes.json is {<npm package>: [{version, date, text}, …]}, at most MOST
// versions a package. A version's text is its entry in the package's
// CHANGELOG.md when it has one, else the subject of the commit that bumped
// package.json to it, after its "<name> <version>: ". date is the day that
// commit landed (YYYY-MM-DD), or the CHANGELOG heading's own, "" when
// neither says.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const MOST = 50
// an entry longer than this is cut: the page shows a few lines of it
export const TEXT_MOST = 4000
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const day = /^\d{4}-\d{2}-\d{2}$/

// The git log changes.json is read from: each commit that touched a
// package's package.json, newest first, with its diff.
export const LOG_ARGS = ["log", "-p", "-U0", "--no-color", "--format=%x01%cs%x09%s", "--", "packages/*/package.json"]

// bumpsFromLog reads LOG_ARGS' output into each package folder's versions:
// {<folder>: Map<version, {date, subject}>}, from the commit that first set
// package.json's top-level version to it (a revert setting an old version
// again doesn't take its place).
export function bumpsFromLog(log) {
  const out = {}
  for (const commit of log.split("\x01").slice(1)) {
    const nl = commit.indexOf("\n")
    const headLine = nl < 0 ? commit : commit.slice(0, nl)
    const tab = headLine.indexOf("\t")
    const date = headLine.slice(0, tab)
    const subject = headLine.slice(tab + 1).trim()
    let dir = null, was = null, now = null
    const done = () => {
      if (dir && now && now !== was && semver.test(now)) ((out[dir] ??= new Map())).set(now, { date: day.test(date) ? date : "", subject })
      dir = was = now = null
    }
    for (const l of (nl < 0 ? "" : commit.slice(nl + 1)).split("\n")) {
      if (l.startsWith("diff --git ")) {
        done()
        // the folder it is in now: b/, after a rename too; a file deeper
        // than packages/<folder>/package.json isn't a package's own
        const m = / b\/packages\/([^/\s]+)\/package\.json$/.exec(l)
        dir = m ? m[1] : null
        continue
      }
      // a top-level key is indented once, by two spaces or a tab
      const v = /^([+-])(?:  |\t)"version"\s*:\s*"([^"]*)"/.exec(l)
      if (v && dir) v[1] === "+" ? (now = v[2]) : (was = v[2])
    }
    done()
  }
  return out
}

// changelogEntries reads a CHANGELOG.md's "## <version>" sections, as the
// packages write them: "## 0.3.5 · 2026-11-10", "## [0.2.6] — 2026-11-29",
// "## 0.1.25". Each one's text is what is under its heading, as written.
export function changelogEntries(md) {
  const out = []
  let cur = null
  for (const l of md.split(/\r?\n/)) {
    const h = /^##\s+\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s*(?:[-—·–(]|\s)\s*\(?(\d{4}-\d{2}-\d{2})\)?)?\s*$/.exec(l)
    if (h) {
      cur = { version: h[1], date: h[2] ?? "", lines: [] }
      out.push(cur)
      continue
    }
    if (/^#{1,2}\s/.test(l)) { cur = null; continue }
    cur?.lines.push(l)
  }
  return out.map(({ version, date, lines }) => ({ version, date, text: lines.join("\n").trim() })).filter((e) => e.text)
}

// what a bump's subject says, after its "<name> <version>: " (or the
// "a 0.1.2, b 0.3.1: " of a commit bumping several)
export function subjectText(subject, version) {
  const i = subject.indexOf(": ")
  return i > 0 && subject.slice(0, i).includes(version) ? subject.slice(i + 2).trim() : subject.trim()
}

// cmp orders versions as semver does, the newer first
export function cmp(a, b) {
  const [ma, pa = ""] = a.split(/-(.*)/s), [mb, pb = ""] = b.split(/-(.*)/s)
  const x = ma.split(".").map(Number), y = mb.split(".").map(Number)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]
  if (pa === pb) return 0
  if (!pa) return -1
  if (!pb) return 1
  return pb.localeCompare(pa, "en", { numeric: true })
}

const cut = (s) => (s.length > TEXT_MOST ? s.slice(0, TEXT_MOST - 1).trimEnd() + "…" : s)

// entriesOf is one package's list: its bumps and its CHANGELOG's entries,
// the CHANGELOG's text first, newest first, MOST at most.
export function entriesOf(bumps = new Map(), changelog = []) {
  const by = new Map()
  for (const [version, b] of bumps) by.set(version, { version, date: b.date, text: subjectText(b.subject, version) })
  for (const c of changelog) {
    const had = by.get(c.version)
    by.set(c.version, { version: c.version, date: c.date || had?.date || "", text: c.text })
  }
  return [...by.values()].filter((e) => e.text).sort((a, b) => cmp(a.version, b.version)).slice(0, MOST).map((e) => ({ ...e, text: cut(e.text) }))
}

// changesOf reads the repository at root: every package that npm gets (not
// a private one), by its package.json's name.
export function changesOf(root, log = execFileSync("git", LOG_ARGS, { cwd: root, encoding: "utf8", maxBuffer: 1 << 30 })) {
  const bumps = bumpsFromLog(log)
  const out = {}
  for (const dir of readdirSync(join(root, "packages")).sort()) {
    const pj = join(root, "packages", dir, "package.json")
    if (!existsSync(pj)) continue
    let manifest
    try { manifest = JSON.parse(readFileSync(pj, "utf8")) } catch { continue }
    if (manifest.private || typeof manifest.name !== "string") continue
    const cl = join(root, "packages", dir, "CHANGELOG.md")
    const list = entriesOf(bumps[dir], existsSync(cl) ? changelogEntries(readFileSync(cl, "utf8")) : [])
    if (list.length) out[manifest.name] = list
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const file = process.argv[2]
  if (!file) {
    console.error("usage: node scripts/changes.mjs <changes.json to write>")
    process.exit(2)
  }
  const root = resolve(import.meta.dirname, "..")
  // a shallow clone has one commit: every version would be missing but the last
  if (execFileSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: root, encoding: "utf8" }).trim() === "true") {
    console.error("changes.mjs needs the whole history: check out with fetch-depth: 0")
    process.exit(1)
  }
  const c = changesOf(root)
  writeFileSync(resolve(file), JSON.stringify(c) + "\n")
  console.log(`changes: ${Object.keys(c).length} packages, ${Object.values(c).reduce((n, l) => n + l.length, 0)} versions`)
}
