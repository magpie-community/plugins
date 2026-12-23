import { posix } from "node:path"

// What a tagged repository is, and the file it loads, as magpie reads them
// (internal/plugin/github.go readTagged). Kept apart from tagged.mjs, which
// reaches GitHub when loaded, so they can be tested.

// READ names this way of reading: tagged.json carries it, and a file read
// another way is read again whole, not only the repositories pushed to.
// 2: an agent plugin with a module of its own is an agent, and hooks are
// read (#1200).
// 3: a page with its own module is a page only when its keywords include
// magpie-page; a page without its own module remains a page as before.
// 4: a local masking model (magpie.privacyModels) without a module of its
// own is kind "privacy".
// 5: carry the package's own display name (magpie.name).
// 6: carry tool classification as a backwards-compatible hint and summaries.
export const READ = 6

export const named = (e) => !!e && (typeof e !== "object" || Object.keys(e).length > 0)

export const pkgEntry = (exports, main) => {
  const pick = (v) => {
    if (typeof v === "string") return v
    if (v && typeof v === "object") {
      if ("." in v) return pick(v["."])
      for (const k of ["bun", "import", "default", "node", "require"]) {
        const s = pick(v[k])
        if (s) return s
      }
    }
    return ""
  }
  return pick(exports) || main || "index.js"
}

// runs is whether Bun loads a module of the package's own (main, exports)
export const runs = (pj) => !!pj.main || named(pj.exports)

const said = (v) => String(v ?? "").trim() !== ""

// a local masking model (magpie.privacyModels) or a rule pack
// (magpie.privacyRules) runs its own launcher in magpie, with no JS host
// entry. A rule pack beside the model is what decides, so one that is
// declared but has no command or categories leaves the package a
// provider. Matches privacyModelsPresent and privacyRulesPresent in
// magpie's internal/plugin/privacy.go (#10170).
const privacyModels = (mg) => said(mg.privacyModels?.command) && mg.privacyRules == null
const privacyRules = (rules) => !!rules && typeof rules === "object" && said(rules.command) && Array.isArray(rules.categories) && rules.categories.length > 0

// kindOf is the kind magpie shows, or "" for a provider
export function kindOf(pj) {
  const mg = pj.magpie ?? {}
  const r = runs(pj)
  if (!r && said(mg.middleware)) return "middleware"
  // a package that adds an agent is an agent plugin, its module (main)
  // only what keeps the agent working, not a provider (#737, #1200)
  if (said(mg.agent)) return "agent"
  if (said(mg.page?.file) && (!r || (Array.isArray(pj.keywords) && pj.keywords.some((k) => typeof k === "string" && k.trim().toLowerCase() === "magpie-page")))) return "page"
  if (!r && said(mg.hooks)) return "hooks"
  if (!r && (privacyModels(mg) || privacyRules(mg.privacyRules))) return "privacy"
  if (r && Array.isArray(pj.keywords) && pj.keywords.some((k) => typeof k === "string" && k.trim().toLowerCase() === "magpie-tools")) return "tools"
  return ""
}

// entryOf is the file the installed plugin loads, which the repository must
// have: its own module when it has one, else the file its kind declares.
// git is whether it is installed from the repository rather than from npm.
export function entryOf(pj, kind, git) {
  const mg = pj.magpie ?? {}
  if (!runs(pj)) {
    if (kind === "middleware") return mg.middleware
    if (kind === "agent") return mg.agent
    if (kind === "page") return mg.page?.file
    if (kind === "hooks") return mg.hooks
    if (kind === "privacy") return ""
  }
  return git ? pkgEntry(pj.exports, pj.main) : pkgEntry(null, "")
}

// PLUGIN_FILE, at a repository's root, names the folder its plugin is in,
// for a repository that keeps the plugin beside other packages:
// {"path": "extensions/magpie"}. The package.json there is the plugin's,
// read in place of the root's. Bun can't install a folder of a repository,
// so such a plugin is listed only when npm has it from that repository
// (#2727). Matches PluginFile and pluginDir in magpie's
// internal/plugin/github.go.
export const PLUGIN_FILE = "magpie-plugin.json"
const dirPath = /^[A-Za-z0-9._@+-]+(\/[A-Za-z0-9._@+-]+)*$/

// dirOf is the folder a PLUGIN_FILE's contents name, "" for the root, or
// null when they name none: a relative path inside the repository, the
// folder or its package.json, of letters, digits and . _ @ + - only.
export function dirOf(said) {
  if (!said || typeof said !== "object" || Array.isArray(said) || typeof said.path !== "string") return null
  let p = said.path.trim()
  if (p === "package.json") p = "."
  if (p.endsWith("/package.json")) p = p.slice(0, -"/package.json".length)
  if (!p || p.length > 200 || p.startsWith("/")) return null
  const c = posix.normalize(p).replace(/\/+$/, "") || "."
  if (c === ".") return ""
  if (c === ".." || c.startsWith("../") || !dirPath.test(c)) return null
  return c
}
