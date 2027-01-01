// Checks registry.json, the list magpie's Plugins page suggests, against
// what magpie's reader (internal/plugin/market.go, parseMarket) takes.
// That reader unmarshals the whole file into typed fields, so one value of
// the wrong type (a string for "providers", "true" for "community") loses
// every listing, not just its own; it keeps an entry only when "package" is
// a name its pkgName pattern matches; and the page sorts by "kind", so an
// unknown kind lists a middleware or an agent as a provider.

// magpie's pkgName (internal/plugin/store.go), and npm's length limit
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const pkgName = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
// a provider's entry has none; plugins.js's kindOf knows these others
export const kinds = ["middleware", "hooks", "agent", "tools", "page", "privacy"]
const fields = ["package", "name", "icon", "providers", "community", "replaces", "kind", "summary"]
const languages = ["en", "zh"]
// magpie fetches the list at most this big (fetchJSONFaithful's limit)
const maxBytes = 1 << 20

const text = (v) => typeof v === "string" && v.trim() !== ""

// The problems with registry.json's text, none when magpie reads it whole.
export function registryProblems(source) {
  if (Buffer.byteLength(source) > maxBytes) return [`registry.json is over ${maxBytes} bytes, more than magpie fetches`]
  let r
  try {
    r = JSON.parse(source)
  } catch (e) {
    return [`registry.json is not JSON: ${e.message}`]
  }
  if (!r || typeof r !== "object" || Array.isArray(r)) return ["registry.json is not an object"]
  const problems = []
  if (r.version !== 1) problems.push(`version ${JSON.stringify(r.version)}, not 1`)
  if (!Array.isArray(r.plugins) || !r.plugins.length) return [...problems, "plugins is not a list of entries"]
  const seen = new Map()
  r.plugins.forEach((e, i) => {
    const at = `plugins[${i}]${text(e?.package) ? ` (${e.package})` : ""}`
    const bad = (why) => problems.push(`${at}: ${why}`)
    if (!e || typeof e !== "object" || Array.isArray(e)) return bad("not an object")
    for (const k of Object.keys(e)) if (!fields.includes(k)) bad(`unknown field ${JSON.stringify(k)}`)
    if (typeof e.package !== "string" || !pkgName.test(e.package) || e.package.length > 214) bad(`package ${JSON.stringify(e.package)} is not an npm package name`)
    else if (seen.has(e.package)) bad(`package listed again (first at plugins[${seen.get(e.package)}])`)
    else seen.set(e.package, i)
    if (!text(e.name)) bad("no name")
    if ("kind" in e && !kinds.includes(e.kind)) bad(`kind ${JSON.stringify(e.kind)} is not one of ${kinds.join(", ")} (a provider has none)`)
    if ("community" in e && typeof e.community !== "boolean") bad("community is not true or false")
    if ("replaces" in e && !text(e.replaces)) bad("replaces is not a subscription id")
    if ("providers" in e && (!Array.isArray(e.providers) || !e.providers.length || !e.providers.every(text))) bad("providers is not a list of provider ids")
    if ("icon" in e) {
      // a bundled icon's name, or a picture: an https URL or a data:image URI
      if (!text(e.icon)) bad("icon is empty")
      else if (/[:/]/.test(e.icon) && !/^(https:\/\/|data:image\/)/i.test(e.icon)) bad(`icon ${JSON.stringify(e.icon.slice(0, 60))} is not https or data:image`)
    }
    if (!e.summary || typeof e.summary !== "object" || Array.isArray(e.summary)) bad("no summary")
    else {
      for (const l of languages) if (!text(e.summary[l])) bad(`no summary.${l}`)
      for (const [l, s] of Object.entries(e.summary)) if (typeof s !== "string") bad(`summary.${l} is not text`)
    }
  })
  return problems
}

// One line for each provider id two or more packages claim, whether in
// registry.json's entries (providers) or among the packages here
// (declarations: {package, name, providers}, as check.mjs reads each
// plugin's auth.provider). An id belongs to a package once, so a package
// may name it both in its entry and in its own source; a second package
// signing in to it fails, and the line names both. Malformed declarations
// are ignored: registryProblems reports an entry's own malformed fields,
// and a package's malformed auth hook is a problem of that package.
export function providerProblems(source, declarations = []) {
  let r
  try {
    r = JSON.parse(source)
  } catch {
    return []
  }
  const entries = Array.isArray(r?.plugins) ? r.plugins : []
  const labels = new Map()
  const owners = new Map()
  const add = (packageName, name, providers) => {
    if (typeof packageName !== "string" || !packageName.trim() || !Array.isArray(providers)) return
    if (!labels.has(packageName)) labels.set(packageName, text(name) ? name.trim() : packageName)
    for (const id of providers) {
      if (!text(id)) continue
      const key = id.trim()
      if (!owners.has(key)) owners.set(key, new Set())
      owners.get(key).add(packageName)
    }
  }
  for (const e of entries) add(e?.package, e?.name, e?.providers)
  if (Array.isArray(declarations)) {
    for (const d of declarations) add(d?.package, d?.name, d?.providers)
  }
  return [...owners]
    .filter(([, pkgs]) => pkgs.size > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, pkgs]) => {
      const who = [...pkgs].sort().map((pkg) => (labels.get(pkg) === pkg ? pkg : `${labels.get(pkg)} (${pkg})`))
      return `provider id ${JSON.stringify(id)} is claimed by ${who.join(", ")}`    })
}

// The entries for a package that isn't here. registry.json lists only the
// packages in packages/: whatever it lists, this repository distributes,
// and a vendor writes to us about it. magpie-bohr, from its author's own
// repo, reversed Bohrium's private gateway and forged its execution header,
// and its rights holder asked us to take it down (d68d7524). A plugin from
// its author's own repository is listed by its author: the magpie-plugin
// topic on GitHub puts it on the Plugins page as unreviewed, with no change
// here. pkgs is each package.json here, parsed.
export function ownOnlyProblems(source, pkgs) {
  let r
  try {
    r = JSON.parse(source)
  } catch {
    return []
  }
  const own = new Set(pkgs.map((p) => p?.name))
  return (Array.isArray(r?.plugins) ? r.plugins : [])
    .filter((e) => typeof e?.package === "string" && !own.has(e.package))
    .map((e) => `${e.package} is not a package here: registry.json lists only packages/. Its author lists it by tagging its GitHub repository magpie-plugin`)
}

// The packages here whose package.json declares an agent (magpie.agent)
// and whose entry isn't "kind": "agent": magpie lists a package that adds
// an agent as an agent, a Bun module (main) beside it or not (#737), so its
// entry says so too. pkgs is each package.json, parsed.
export function agentKindProblems(source, pkgs) {
  let r
  try {
    r = JSON.parse(source)
  } catch {
    return []
  }
  const kindOf = new Map((Array.isArray(r?.plugins) ? r.plugins : []).map((e) => [e?.package, e?.kind]))
  return pkgs
    .filter((p) => typeof p?.magpie?.agent === "string" && p.magpie.agent.trim() && kindOf.has(p.name) && kindOf.get(p.name) !== "agent")
    .map((p) => `${p.name} declares magpie.agent, but its entry's kind is ${JSON.stringify(kindOf.get(p.name) ?? null)}, not "agent"`)
}

// The ports a package listens on unless its user moves it: its page
// service's (magpie.page.service.port, and the default of the option that
// moves it, magpie.options[service.option]; magpie hands the service the
// option's value when the user set one, else the declared port: ServicePort
// in magpie's internal/plugin/page.go), and the default of every top-level
// option whose name ends in "port" (port, settingsPort, diagnosticsPort),
// for a server a package starts by itself. A port inside an option's
// object (mail-watch's smtp.port) is one it connects to, not one it
// listens on. pkg is a package.json, parsed.
const portNumber = (v) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0
}

export function declaredPorts(pkg) {
  const out = new Set()
  const sv = pkg?.magpie?.page?.service
  const opts = pkg?.magpie?.options
  const own = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {}
  if (sv && typeof sv === "object") {
    if (portNumber(sv.port)) out.add(portNumber(sv.port))
    const option = typeof sv.option === "string" ? sv.option.trim() : ""
    if (option && Object.hasOwn(own, option) && portNumber(own[option])) out.add(portNumber(own[option]))
  }
  for (const [k, v] of Object.entries(own)) if (/port$/i.test(k) && portNumber(v)) out.add(portNumber(v))
  return [...out].sort((a, b) => a - b)
}

// The ports a package's own code sets as a constant: NAME = 3488 where
// NAME is PORT or ends in _PORT (DEFAULT_PORT, SETTINGS_PORT,
// GATE_DEFAULT_PORT), or PORT_BASE; not IMPORT_MOST or a count like
// CALLBACK_PORT_TRIES. text is a source file's.
export function codePorts(text) {
  const out = new Set()
  for (const m of String(text).matchAll(/\b(?:[A-Z][A-Z0-9_]*_)?PORT(?:_BASE)?\s*=\s*(\d{2,5})\b/g)) if (portNumber(m[1])) out.add(Number(m[1]))
  return [...out].sort((a, b) => a - b)
}

// Whether npm packs path (relative to the package) for a package.json
// files list: the last entry that matches wins, "!" leaves out, and a
// folder's entry takes what is under it. No list packs everything.
export function ships(path, files) {
  if (!Array.isArray(files)) return true
  let on = false
  for (const raw of files) {
    if (typeof raw !== "string") continue
    const neg = raw.startsWith("!")
    const pat = raw.slice(neg ? 1 : 0).replace(/^\.\//, "").replace(/\/+$/, "")
    if (!pat) continue
    const hit = path === pat || path.startsWith(pat + "/") || (/[*?[{]/.test(pat) && (new Bun.Glob(pat).match(path) || new Bun.Glob(pat + "/**").match(path)))
    if (hit) on = !neg
  }
  return on
}

// A package's own source, as undeclaredPortProblems reads it: each .js,
// .mjs, .cjs, .ts and .tsx file under dir that npm packs (ships; bundles
// in dist/ too), but not node_modules, tests or source maps. path is
// relative to dir.
export function sourceFiles(dir) {
  const out = []
  const walk = (rel) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!/^(node_modules|test|tests|__tests__|_tmp|\..*)$/.test(e.name)) walk(r)
      } else if (e.isFile() && /\.(m|c)?[jt]sx?$/.test(e.name) && !/\.(test|spec)\.[^.]+$/.test(e.name) && !/\.d\.ts$/.test(e.name)) {
        out.push({ path: r, text: readFileSync(join(dir, r), "utf8") })
      }
    }
  }
  walk("")
  let files
  try {
    files = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).files
  } catch {}
  return out.filter((f) => ships(f.path, files))
}

// One line for each port a package's code sets (codePorts) that its
// package.json doesn't declare (declaredPorts): portProblems can't see it,
// so a second package could take it unchecked (page-agent-console's gate
// on page-fingerprint's 3488, plugins#1933). files is [{path, text}], the
// package's own source.
export function undeclaredPortProblems(pkg, files) {
  const declared = new Set(declaredPorts(pkg))
  const name = typeof pkg?.name === "string" ? pkg.name : "(no name)"
  const at = new Map()
  for (const { path, text } of files) for (const port of codePorts(text)) if (!declared.has(port) && !at.has(port)) at.set(port, path)
  return [...at]
    .sort(([a], [b]) => a - b)
    .map(([port, path]) => `${name} sets port ${port} in ${path} but doesn't declare it: name it in magpie.page.service, or in a magpie.options key ending in "port", so no other package takes it`)
}

// The value a page's own service sends as its frame-ancestors: magpie's
// window is wails:// on macOS and Linux and http://wails.localhost on
// Windows, `magpie web` is loopback, and opened from another computer
// magpie serves the page itself ('self'). It is written as code: only on
// Windows is wails.localhost magpie's window. On macOS and Linux it is any
// page's, since WebKit asks the network's DNS for it (plugins#3210).
export const FRAMED_BY = "`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === \"win32\" ? \"http://wails.localhost:*\" : \"wails:\"}`"

// One line for a package whose page has a service that any website could
// put in a frame. The page carries its service's token, so a website that
// lays it, unseen, over a button of its own has the reader's click change
// a setting, delete or spend. A service that serves HTML names
// frame-ancestors, and never *, http: or https:, which every website is,
// nor http://wails.localhost without asking first whether this is Windows.
// files is [{path, text}], the package's own source (sourceFiles).
export function framingProblems(pkg, files) {
  if (!pkg?.magpie?.page) return []
  const name = typeof pkg.name === "string" ? pkg.name : "(no name)"
  // a comment that names the directive isn't one a browser gets
  const code = files.map((f) => ({ path: f.path, text: f.text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "") }))
  const server = (f) => /createServer|Bun\.serve/.test(f.text)
  const html = (f) => /["'`]text\/html/.test(f.text)
  if (!code.some(server) || !code.some(html)) return []
  const serves = code.find((f) => server(f) && html(f)) ?? code.find(server)
  const lists = code.flatMap((f) => [...f.text.matchAll(/frame-ancestors\s+([^;"`\n]+)/g)].map((m) => ({ path: f.path, sources: m[1].trim().split(/\s+/) })))
  if (!lists.length) return [`${name} serves its page from ${serves.path} with no frame-ancestors, so any website can put it in a frame and have its buttons clicked: send Content-Security-Policy: ${FRAMED_BY}`]
  const every = lists
    .filter((l) => l.sources.some((x) => /^(\*|https?:(\/\/\*(:\*)?)?)$/i.test(x)))
    .map((l) => `${name} lets any website put its page in a frame (frame-ancestors ${l.sources.join(" ")} in ${l.path}): send ${FRAMED_BY}`)
  const anywhere = code
    .filter((f) => /frame-ancestors/.test(f.text) && [...f.text.matchAll(/(=== ?["']win32["']\s*\?\s*["'`])?https?:\/\/wails\.localhost/g)].some((m) => !m[1]))
    .map((f) => `${name} lets http://wails.localhost put its page in a frame on every system (${f.path}), and on macOS and Linux that name is any page's: send ${FRAMED_BY}`)
  return [...every, ...anywhere]
}

// One line for each port two or more packages declare (declaredPorts):
// with both installed, the server that starts second can't bind it, or
// its page opens the other package's (plugins#1931, #1925, #1933). pkgs is each
// package.json, parsed: the packages here, and the listed ones from
// elsewhere as npm's latest has them.
export function portProblems(pkgs) {
  const by = new Map()
  for (const p of pkgs) {
    const name = typeof p?.name === "string" ? p.name : "(no name)"
    for (const port of declaredPorts(p)) {
      if (!by.has(port)) by.set(port, [])
      if (!by.get(port).includes(name)) by.get(port).push(name)
    }
  }
  return [...by]
    .filter(([, names]) => names.length > 1)
    .sort(([a], [b]) => a - b)
    .map(([port, names]) => {
      const who = names.length === 2 ? `${names[0]} and ${names[1]} both` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} all`
      return `${who} declare port ${port} as a default they listen on: move all but one to a port no other package declares`
    })
}
