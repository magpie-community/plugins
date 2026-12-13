// Fails when registry.json lists a package that isn't in this repo and
// isn't on npm.
//   bun scripts/listed.mjs <base-ref>   entries added or changed since base
//   bun scripts/listed.mjs --all        every entry
// magpie installs a listed package by its name from npm. A package here is
// also served from the dist branch (README, Publishing), so it may be
// listed before npm has it (scripts/new-to-npm.sh names it). One from
// elsewhere has only npm: listed while its name is free, it is offered in
// magpie's Plugins page to whoever publishes that name first (plugins#1720
// listed magpie-digital-pet, which npm had never seen). So an added or
// changed entry for such a package needs it on npm now, with a latest
// version, and the version too when the entry names one. When npm can't be
// asked (an outage, a timeout, a reply that isn't JSON), whether it is
// published is unknown, and the check fails rather than pass it.
//
// It also fails when a default port a package listens on (declaredPorts
// in registry.mjs) is one two packages declare, counting each listed package
// from elsewhere as npm's latest has it (plugins#1931): asked when an entry
// from elsewhere is added or changed, when a package here declares other
// ports than at the base, and with --all. scripts/check.mjs checks the
// packages here against each other without npm.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { declaredPorts, portProblems } from "./registry.mjs"

export const registry = "https://registry.npmjs.org"

const entriesOf = (source) => {
  const r = JSON.parse(source)
  return Array.isArray(r?.plugins) ? r.plugins.filter((e) => e && typeof e.package === "string") : []
}

// The entries of head that are added or changed since base and whose
// package isn't one of own (the names of the packages here), each as
// {package, version}; version is null when the entry names none. base is
// registry.json's text at the base, or null when there is none (every
// entry is then new). head that isn't JSON throws.
export function entriesToCheck(head, base, own) {
  let before = new Map()
  if (base !== null) {
    try {
      before = new Map(entriesOf(base).map((e) => [e.package, JSON.stringify(e)]))
    } catch {
      // a base that can't be read checks every entry, never fewer
    }
  }
  return entriesOf(head)
    .filter((e) => !own.has(e.package) && before.get(e.package) !== JSON.stringify(e))
    .map((e) => ({ package: e.package, version: typeof e.version === "string" ? e.version : null }))
}

// Whether npm has the package (with a latest version) and, when version
// isn't null, that version. Resolves true or false; rejects when npm
// couldn't be asked, which means unknown.
export async function onNPM(name, version, fetchImpl = globalThis.fetch, timeoutMs = 20000) {
  const url = `${registry}/${name.replace("/", "%2F")}`
  let why
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchImpl(url, {
        headers: { accept: "application/vnd.npm.install-v1+json" },
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status === 404) return false
      if (res.status !== 200) {
        why = `npm answered ${res.status}`
        continue
      }
      let doc
      try {
        doc = JSON.parse(await res.text())
      } catch {
        why = "npm's reply is not JSON"
        continue
      }
      const versions = doc?.versions && typeof doc.versions === "object" ? doc.versions : {}
      // an unpublished package keeps a document with no versions
      const latest = doc?.["dist-tags"]?.latest
      if (typeof latest !== "string" || !Object.hasOwn(versions, latest)) return false
      return version === null || Object.hasOwn(versions, version)
    } catch (e) {
      why = e?.name === "TimeoutError" ? `no answer from npm in ${timeoutMs / 1000}s` : `npm couldn't be reached: ${e?.message ?? e}`
    }
  }
  throw new Error(why)
}

// The package.json of name's latest version on npm, its magpie field
// included (the install document onNPM reads leaves it out), or null when
// npm has no such package. Rejects when npm couldn't be asked.
export async function latestManifest(name, fetchImpl = globalThis.fetch, timeoutMs = 20000) {
  const url = `${registry}/${name.replace("/", "%2F")}/latest`
  let why
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) })
      if (res.status === 404) return null
      if (res.status !== 200) {
        why = `npm answered ${res.status}`
        continue
      }
      try {
        const doc = JSON.parse(await res.text())
        if (doc && typeof doc === "object" && !Array.isArray(doc)) return doc
        why = "npm's reply is not a package.json"
      } catch {
        why = "npm's reply is not JSON"
      }
    } catch (e) {
      why = e?.name === "TimeoutError" ? `no answer from npm in ${timeoutMs / 1000}s` : `npm couldn't be reached: ${e?.message ?? e}`
    }
  }
  throw new Error(why)
}

// One line for each default port two packages declare: own is each
// package.json here, names the listed packages from elsewhere, whose
// package.json lookup (latestManifest's shape) gives. One npm couldn't say
// about is unknown and fails; one npm doesn't have declares nothing (the
// entry's own check says it isn't there).
export async function portClashes(own, names, lookup) {
  const pkgs = [...own]
  const out = []
  const got = await Promise.all(names.map((name) => lookup(name).then((m) => ({ name, m }), (err) => ({ name, err }))))
  for (const { name, m, err } of got) {
    if (err) out.push(`the ports ${name} declares are unknown (${err.message}), so it is not passed; run the check again.`)
    else if (m) pkgs.push({ ...m, name })
  }
  return [...out, ...portProblems(pkgs)]
}

// The names of the packages here whose declared ports differ from those
// at the base: before is a package.json's text at the base by its folder
// name, or null when the base had none.
export function portsMoved(pkgs, before) {
  const key = (p) => JSON.stringify(declaredPorts(p).sort((a, b) => a - b))
  return pkgs
    .filter(({ dir, pkg }) => {
      let old = null
      try {
        const text = before(dir)
        old = text === null ? null : JSON.parse(text)
      } catch {
        // a base that can't be read counts as moved: checked, never skipped
        return true
      }
      return key(pkg) !== key(old)
    })
    .map(({ pkg }) => pkg.name)
}

// One line for each entry npm doesn't have or couldn't say. lookup is
// onNPM's shape.
export async function unlisted(entries, lookup) {
  const out = []
  for (const e of entries) {
    const at = e.version === null ? e.package : `${e.package}@${e.version}`
    try {
      if (!(await lookup(e.package, e.version))) out.push(`${at} is not on npm. registry.json lists a package from outside packages/ only once it is published: until then its name goes to whoever publishes it first.`)
    } catch (err) {
      out.push(`whether ${at} is on npm is unknown (${err.message}), so it is not passed; run the check again.`)
    }
  }
  return out
}

if (import.meta.main) {
  const arg = process.argv[2]
  if (!arg || /^0+$/.test(arg)) {
    console.log("no base to compare with: bun scripts/listed.mjs <base-ref> | --all")
    process.exit(0)
  }
  const root = resolve(import.meta.dir, "..")
  const ownPkgs = readdirSync(join(root, "packages"))
    .filter((dir) => existsSync(join(root, "packages", dir, "package.json")))
    .map((dir) => ({ dir, pkg: JSON.parse(readFileSync(join(root, "packages", dir, "package.json"), "utf8")) }))
  const own = new Set(ownPkgs.map(({ pkg }) => pkg.name))
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  let base = null
  if (arg !== "--all") {
    // a base git doesn't have is a failure, not "nothing listed before"
    try {
      git("cat-file", "-e", `${arg}^{commit}`)
    } catch {
      console.log(`::error::git has no commit ${arg} to compare registry.json with`)
      process.exit(1)
    }
    try {
      base = git("show", `${arg}:registry.json`)
    } catch {
      base = null
    }
  }
  const head = readFileSync(join(root, "registry.json"), "utf8")
  const entries = entriesToCheck(head, base, own)
  const problems = await unlisted(entries, (name, version) => onNPM(name, version))
  for (const p of problems) console.log(`::error file=registry.json::${p}`)
  const moved =
    arg === "--all"
      ? []
      : portsMoved(ownPkgs, (dir) => {
          try {
            return git("show", `${arg}:packages/${dir}/package.json`)
          } catch {
            return null
          }
        })
  let clashes = []
  if (arg === "--all" || entries.length || moved.length) {
    const elsewhere = entriesToCheck(head, null, own).map((e) => e.package)
    clashes = await portClashes(
      ownPkgs.map(({ pkg }) => pkg),
      elsewhere,
      (name) => latestManifest(name),
    )
    for (const p of clashes) console.log(`::error::${p}`)
  }
  if (problems.length || clashes.length) process.exit(1)
  const scope = arg === "--all" ? "every entry" : `every entry added or changed since ${arg}`
  console.log(`${scope} from outside packages/ is on npm (${entries.length} checked)`)
  if (arg === "--all" || entries.length || moved.length) console.log("no two packages declare one default port, listed ones from elsewhere as npm's latest has them")
}
