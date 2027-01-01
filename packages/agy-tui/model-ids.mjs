// A copy of packages/agy-cli/model-ids.mjs (each package is published alone):
// a change to one goes to the other. Here currentHome is the account whose
// usage is being read (account.mjs).
import { currentHome } from "./account.mjs"

// The runtime catalog `agy models` listed for each account (keyed by
// currentHome() ?? ""), so usage windows name the ids that account serves
// without one account's refresh overwriting another's (usage.mjs stays
// import-free of index.mjs).
//
// rows(): [{ id, name, effort? }] — the shape `agy models` parses into
// (parseAgyModels), the saved catalog, and FALLBACK_MODELS.
//
// nameIndex(): display name ("Claude Opus 5.5", case- and space-insensitive)
// → the family id ("claude-opus-5-5") and every effort variant id agy listed
// in it, plus the bare family id itself even when agy lists no variant of
// that name (the catalog serves it as its default).

const states = new Map()

// Orchestrator is a planner the bridge doesn't serve (index.mjs's
// orchestratorRefusal): agy lists it, and its usage group names it beside
// the Gemini models, but no window is made for it. A window of a model the
// provider never lists is one magpie can't tell the account's picks from
// (#1891: with the pools' models unpicked, Orchestrator (Argon) was the one
// window left of the card, and the menu bar showed it alone).
export function isOrchestrator(model) {
  const id = typeof model === "string" ? model : model?.id ?? ""
  const name = typeof model === "string" ? "" : model?.name ?? ""
  return /^gemini-[a-z0-9.]*-?orchestrator/i.test(id) || /^Orchestrator\b/i.test(name)
}

export function storeCatalogRows(list) {
  const key = currentHome() ?? ""
  const rows = Array.isArray(list) ? list.filter(model => model && typeof model.id === "string" && model.id && !isOrchestrator(model)) : null
  if (!rows) {
    states.delete(key)
    return
  }
  states.set(key, { rows, index: null })
}

export function catalogRows() {
  const rows = states.get(currentHome() ?? "")?.rows
  return rows ? [...rows] : null
}

const normalizeName = (value) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ").replace(/[.,;]$/, "")

// `agy models` names its variants "Gemini 4 Hydrogen (High)" while usage
// groups say "Gemini 4 Hydrogen": match on the name without the effort
// suffix, too, so every variant of a family answers its display name.
const stripEffortSuffix = (name) => name.replace(/\s+\((?:high|medium|low|minimal|xhigh|max)\)$/i, "")

// In "Models within this group: A, B and C", the separator before "and" can
// be a comma (as agy prints today) or nothing at all.
function listedNames(description) {
  const listed = /Models within this group:\s*(.+)/i.exec(String(description ?? ""))
  if (!listed) return null
  return listed[1]
    .split(/,|\s+and\s+/i)
    .map(normalizeName)
    .filter(Boolean)
}

export function nameIndex() {
  const state = states.get(currentHome() ?? "")
  if (!state?.rows) return new Map()
  if (state.index) return state.index
  const index = new Map()
  const families = new Map()
  const shown = new Map() // family -> its display name
  const claims = new Map() // display name -> the families that use it
  for (const model of state.rows) {
    const effort = /-(high|medium|low|minimal|xhigh|max)$/i.exec(model.id)?.[1]?.toLowerCase() || ""
    const family = effort ? model.id.slice(0, -(effort.length + 1)) : model.id
    if (!families.has(family)) families.set(family, new Set())
    families.get(family).add(model.id)
    const name = normalizeName(model.name)
    if (!name) continue
    // the family's name as agy shows it, its effort word left off
    if (!shown.has(family)) shown.set(family, stripEffortSuffix(String(model.name).trim().replace(/\s+/g, " ")))
    for (const alias of [name, stripEffortSuffix(name)]) {
      if (!claims.has(alias)) claims.set(alias, new Set())
      claims.get(alias).add(family)
    }
  }
  for (const [family, ids] of families) {
    // the bare id the catalog serves even when agy lists no variant of it
    ids.add(family)
  }
  for (const [name, owners] of claims) {
    // one name, two families: no match, rather than whichever came first
    if (owners.size !== 1) continue
    const [family] = owners
    index.set(name, { family, ids: families.get(family), name: shown.get(family) || family })
  }
  state.index = index
  return index
}

// familiesInGroup answers the model families a usage group covers, each
// { id, name, ids }: the family id, its display name without the effort
// word ("Claude Opus 5.5"), and every id of it the catalog serves. Group
// names are matched against the catalog's display names; a name that
// matches nothing is left out, as is a group whose description names no
// model and whose own name isn't a catalog name either.
export function familiesInGroup(group) {
  const index = nameIndex()
  if (!index.size) return []
  const found = new Map()
  const add = entry => { if (entry && !found.has(entry.family)) found.set(entry.family, entry) }
  for (const name of listedNames(group?.description) || []) add(index.get(name))
  if (!found.size) {
    add(index.get(normalizeName((group?.displayName || group?.display_name || group?.name || "").replace(/\s+models$/i, ""))))
  }
  return [...found.values()].map(e => ({ id: e.family, name: e.name, ids: [...e.ids].sort() }))
}

// catalogFamilies answers every model family the catalog serves under a
// display name of its own, each { id, name, ids } as familiesInGroup gives
// them.
export function catalogFamilies() {
  const seen = new Map()
  for (const e of nameIndex().values()) if (!seen.has(e.family)) seen.set(e.family, e)
  return [...seen.values()].map(e => ({ id: e.family, name: e.name, ids: [...e.ids].sort() }))
}

// listsModels says a usage group's description names its models ("Models
// within this group: …"), as Argon's ("For paid Pro plans, Argon quota is
// separate…") doesn't.
export function listsModels(group) {
  return listedNames(group?.description) !== null
}

// modelsInGroup answers the ids to put on a usage window: every id of
// every family the group covers (familiesInGroup).
export function modelsInGroup(group) {
  const ids = new Set()
  for (const family of familiesInGroup(group)) for (const id of family.ids) ids.add(id)
  return [...ids].sort()
}
