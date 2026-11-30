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
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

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
  const own = new Set(
    readdirSync(join(root, "packages"))
      .map((n) => join(root, "packages", n, "package.json"))
      .filter(existsSync)
      .map((f) => JSON.parse(readFileSync(f, "utf8")).name),
  )
  let base = null
  if (arg !== "--all") {
    const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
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
  const entries = entriesToCheck(readFileSync(join(root, "registry.json"), "utf8"), base, own)
  const problems = await unlisted(entries, (name, version) => onNPM(name, version))
  for (const p of problems) console.log(`::error file=registry.json::${p}`)
  if (problems.length) process.exit(1)
  const scope = arg === "--all" ? "every entry" : `every entry added or changed since ${arg}`
  console.log(`${scope} from outside packages/ is on npm (${entries.length} checked)`)
}
