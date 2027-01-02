// Fails when a package's shipped files changed since <base> while its
// version stayed the same.
//   bun scripts/bumped.mjs <base-ref>
// A version is packed once: the dist branch keeps the first tarball made of
// it (scripts/dist.mjs), npm refuses to publish it twice, and magpie's
// update compares versions only. So a change shipped under a version that
// is already out never reaches anyone who has that version, and new
// installs from dist get the old code under the new number (plugins#1131:
// astudio 0.2.2's DeepSeek-V4.1-Flash fill-in went out without a bump).
// README.md is left out: magpie reads it from dist's index.json, which is
// written again on every run. Files npm doesn't pack (tests) don't count.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { cmp } from "./changes.mjs"

// A version is packed once (scripts/dist.mjs), npm refuses to publish it
// twice, and magpie's update compares versions numerically. So bumping from
// 0.1.9 down to 0.1.8 passes the "version changed" check yet leaves users
// on 0.1.9 stuck with the old code. cmp (scripts/changes.mjs) orders the
// newer first: cmp(a, b) > 0 means a is older than b.
// A new package (no base version) has no order to go backwards in.
export function downgraded(changed, versionAt, packed) {
  const byDir = new Map()
  for (const p of changed) {
    const m = /^(packages\/[^/]+)\/(.+)$/.exec(p)
    if (!m) continue
    if (!byDir.has(m[1])) byDir.set(m[1], [])
    byDir.get(m[1]).push(m[2])
  }
  const out = []
  for (const [dir, files] of byDir) {
    const head = versionAt(dir, "head")
    const base = versionAt(dir, "base")
    if (head === null || base === null || !cmp(head, base)) continue
    if (cmp(head, base) > 0 && files.some((f) => f !== "README.md" && new Set(packed(dir)).has(f))) out.push(`${dir}: ${base} -> ${head}`)
  }
  return out.sort()
}

// unbumped lists "<dir>@<version>: files…" for each package whose shipped
// files changed with its version the same. changed: repo paths changed
// since base. versionAt(dir, "base"|"head"): the version, or null when
// the package isn't there. packed(dir): the paths npm packs at head or
// packed at base, relative to dir — the base side matters because a
// deleted shipped file is in no head tarball, and deleting one under the
// same version changes what that version should contain just as editing
// one does.
export function unbumped(changed, versionAt, packed) {
  const byDir = new Map()
  for (const p of changed) {
    const m = /^(packages\/[^/]+)\/(.+)$/.exec(p)
    if (!m) continue
    if (!byDir.has(m[1])) byDir.set(m[1], [])
    byDir.get(m[1]).push(m[2])
  }
  const out = []
  for (const [dir, files] of byDir) {
    const head = versionAt(dir, "head")
    const base = versionAt(dir, "base")
    if (head === null || base === null || head !== base) continue
    const ships = new Set(packed(dir))
    const hit = files.filter((f) => f !== "README.md" && ships.has(f)).sort()
    if (hit.length) out.push(`${dir}@${head}: ${hit.join(", ")}`)
  }
  return out.sort()
}

// shippedAt is what npm packed from a tree at some ref: the paths a
// package.json "files" list names (a file, a folder, or a glob, with
// "!…" taking one back out), plus package.json, README.md and LICENSE,
// which npm always packs. No "files" list packs the tree as it stands.
// paths are relative to the package folder, as packed() gives them.
export function shippedAt(files, paths) {
  if (!Array.isArray(files)) return [...paths]
  const match = (entry, p) => {
    const e = entry.replace(/^\.\//, "").replace(/\/$/, "")
    if (!e) return false
    if (!/[*?]/.test(e)) return p === e || p.startsWith(e + "/")
    const re = new RegExp("^" + e.split("**").map((part) =>
      part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")).join(".*") + "$")
    return re.test(p)
  }
  const out = new Set(paths.filter((p) => ["package.json", "README.md", "LICENSE"].includes(p)))
  for (const p of paths) {
    let ships = false
    for (const entry of files) {
      if (typeof entry !== "string") continue
      if (entry.startsWith("!")) { if (match(entry.slice(1), p)) ships = false }
      else if (match(entry, p)) ships = true
    }
    if (ships) out.add(p)
  }
  return [...out]
}

if (import.meta.main) {
  const base = process.argv[2]
  if (!base || /^0+$/.test(base)) {
    console.log("no base to compare with")
    process.exit(0)
  }
  const root = resolve(import.meta.dir, "..")
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const changed = git("diff", "--name-only", base, "HEAD", "--", "packages").split("\n").filter(Boolean)
  const versionAt = (dir, at) => {
    try {
      const src = at === "head" ? (existsSync(join(root, dir, "package.json")) ? readFileSync(join(root, dir, "package.json"), "utf8") : null) : git("show", `${base}:${dir}/package.json`)
      return src === null ? null : JSON.parse(src).version ?? null
    } catch {
      return null
    }
  }
  const packed = (dir) => {
    const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: join(root, dir), encoding: "utf8" })
    const head = JSON.parse(out)[0].files.map((f) => f.path)
    // and what the base shipped, so a file deleted since then still counts
    let was = []
    try {
      const files = JSON.parse(git("show", `${base}:${dir}/package.json`)).files
      const tree = git("ls-tree", "-r", "--name-only", base, "--", dir).split("\n").filter(Boolean)
        .map((p) => p.slice(dir.length + 1))
      was = shippedAt(files, tree)
    } catch {}
    return [...new Set([...head, ...was])]
  }
  const problems = [...unbumped(changed, versionAt, packed), ...downgraded(changed, versionAt, packed).map(
    (p) => `${p} went backwards; raise the version so magpie's update sees it`)]
  if (problems.length) {
    for (const p of problems) console.log(`::error::${p}`)
    process.exit(1)
  }
  console.log(`every package that changed since ${base} has a higher version`)
}
