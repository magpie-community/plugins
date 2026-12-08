// One model for each of Antigravity's models, its efforts as variants.
//
// `agy models` lists a model once for each thinking level it runs at:
// claude-opus-5-5-low "Claude Opus 5.5 (Low)" and claude-opus-5-5-high
// "Claude Opus 5.5 (High)". Listed as they are, a picker showed each model
// three times over (baranwang on X). So a model agy lists at two levels or
// more is listed once, by the id without the level (claude-opus-5-5), with
// the levels as its variants, and a request for it runs agy at the level the
// agent asks for (foldModels, agyModelOf). The levels' own ids stay the
// model's (former): a pick, a routing group or an agent left on
// claude-opus-5-5-low is still served, by agy at that level.
//
// A model agy lists at one level (gpt-oss-120b-medium) is listed as it is,
// and so is one whose id without the level agy lists too, and Orchestrator,
// whose Carbon and Argon are planners, not levels.

export const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"]
const LEVEL = /-(minimal|low|medium|high|xhigh|max)$/i
const LEVEL_NAME = /\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i

function isOrchestrator(m) {
  return /orchestrator/i.test(m.id) || /^Orchestrator\b/i.test(m.name ?? "")
}

// foldModels is list (`agy models`, parseModels) with each model agy lists
// at two levels or more as one: { id, name, variants, former } where
// variants are its levels, least first, and former the ids it was listed
// by. routes says, for each such model, the id of each level and the one
// run when the request names none (defaultEffort).
//
// The default is high, or the highest level there is without it: what
// Antigravity itself starts on (its model config's defaultAgentModelId is
// gemini-3.8-flash-high, and its Recommended list leads each model with
// its -high), and what agy-cli and magpie's own Antigravity ran a model
// named without its level at.
export function foldModels(list) {
  const rows = Array.isArray(list) ? list.filter((m) => m && typeof m.id === "string" && m.id) : []
  const ids = new Set(rows.map((m) => m.id))
  const families = new Map()
  for (const m of rows) {
    const level = LEVEL.exec(m.id)
    if (!level || isOrchestrator(m)) continue
    const id = m.id.slice(0, level.index)
    if (!families.has(id)) families.set(id, [])
    families.get(id).push({ ...m, effort: level[1].toLowerCase() })
  }
  // A name that says another level than its id isn't taken for either:
  // Antigravity's own config has gemini-3.5-flash-low named "Gemini 3.5
  // Flash (Medium)" and gemini-3.5-flash-extra-low "(Low)" (magpie's
  // testdata/antigravity-models-2026-10-20.json), so such a model is
  // listed as agy lists it.
  const saysOther = (l) => { const n = LEVEL_NAME.exec(l.name ?? ""); return n && n[1].toLowerCase() !== l.effort }
  for (const [id, levels] of families) {
    if (levels.length < 2 || new Set(levels.map((l) => l.effort)).size !== levels.length || ids.has(id) || levels.some(saysOther)) families.delete(id)
  }
  const models = []
  const routes = new Map()
  const familyOf = new Map()
  for (const [id, levels] of families) for (const l of levels) familyOf.set(l.id, id)
  for (const m of rows) {
    const id = familyOf.get(m.id)
    if (!id) {
      models.push({ id: m.id, name: m.name })
      continue
    }
    if (routes.has(id)) continue
    const levels = [...families.get(id)].sort((a, b) => EFFORT_ORDER.indexOf(a.effort) - EFFORT_ORDER.indexOf(b.effort))
    const efforts = levels.map((l) => l.effort)
    const defaultEffort = efforts.includes("high") ? "high" : efforts.at(-1)
    const named = levels.find((l) => l.effort === defaultEffort)
    const name = String(named.name ?? "").replace(LEVEL_NAME, "").trim()
    models.push({ id, name: name && name !== named.id ? name : id, variants: efforts, former: levels.map((l) => l.id) })
    routes.set(id, { byEffort: new Map(levels.map((l) => [l.effort, l.id])), efforts, defaultEffort })
  }
  return { models, routes }
}

// effortOf is the level a request asks for, "" for none: thinking turned
// off first, then what magpie says the agent asked for (X-Magpie-Effort,
// said), then output_config.effort, then the Chat fields. Thinking off wins
// over every explicit level: it asks for no level at all, leaving the model
// at its default; with no effective level asked anywhere it keeps the old
// least-level answer. An unrecognized word is not a level.
function levelOf(word) {
  const e = String(word ?? "").trim().toLowerCase()
  if (!e) return ""
  if (e === "none" || e === "off") return "minimal"
  if (e === "ultra") return "max"
  return EFFORT_ORDER.includes(e) ? e : ""
}

export function effortOf(body, said = "") {
  const words = [said, body?.output_config?.effort, body?.reasoning_effort, body?.reasoningEffort, body?.reasoning?.effort]
  if (body?.thinking?.type === "disabled") {
    const asked = words.some((word) => levelOf(word))
    return asked ? "" : "minimal"
  }
  for (const w of words) {
    const e = levelOf(w)
    if (e) return e
  }
  return ""
}

// closestEffort is the level of efforts nearest effort, the higher of two
// as near.
export function closestEffort(effort, efforts) {
  const at = EFFORT_ORDER.indexOf(effort)
  let best = efforts[0]
  for (const e of efforts.slice(1)) {
    const d = Math.abs(EFFORT_ORDER.indexOf(e) - at)
    const bd = Math.abs(EFFORT_ORDER.indexOf(best) - at)
    if (d < bd || (d === bd && EFFORT_ORDER.indexOf(e) > EFFORT_ORDER.indexOf(best))) best = e
  }
  return best
}

// agyModelOf is the id agy is run with for a request for model: a level's
// own id as it is (a pick or setting from before the levels were one
// model), and a model listed with its levels as variants at the level the
// request asks for, or its default. list is the account's `agy models` as
// kept; with none kept, model is run as it is.
export function agyModelOf(model, list, body, said = "") {
  if (!model || !Array.isArray(list) || list.some((m) => m?.id === model)) return model
  const route = foldModels(list).routes.get(model)
  if (!route) return model
  const asked = effortOf(body, said)
  return route.byEffort.get(asked ? closestEffort(asked, route.efforts) : route.defaultEffort)
}
