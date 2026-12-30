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
// agy may list the id without a level too (gemini-helium beside
// gemini-helium-high, GoldenLoaf12h on X, five rows of one model). It is one
// model all the same: a request that names a level runs that one, and a
// request that names none runs the id without a level, as agy lists it. One
// level is enough for that when its name says it is one.
//
// A model agy lists at one level alone (gpt-oss-120b-medium) is listed as it
// is, and so is Orchestrator, whose Carbon and Argon are planners, not
// levels.

export const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"]
const LEVEL = /-(minimal|low|medium|high|xhigh|max)$/i
const LEVEL_NAME = /\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i

function isOrchestrator(m) {
  return /orchestrator/i.test(m.id) || /^Orchestrator\b/i.test(m.name ?? "")
}

// foldModels is list (`agy models`, parseModels) with each model agy lists
// at two levels or more, or at a level and without one, as one: { id, name,
// variants, former } where variants are its levels, least first, and former
// the ids they were listed by. routes says, for each such model, the id of
// each level and the one run when the request names none (defaultEffort, ""
// for the id without a level where agy lists it).
//
// Where it doesn't, the default is high, or the highest level there is
// without it: what Antigravity itself starts on (its model config's
// defaultAgentModelId is gemini-3.8-flash-high, and its Recommended list
// leads each model with its -high), and what agy-cli and magpie's own
// Antigravity ran a model named without its level at.
export function foldModels(list) {
  const rows = Array.isArray(list) ? list.filter((m) => m && typeof m.id === "string" && m.id) : []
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
  const plains = new Map(rows.filter((m) => families.has(m.id)).map((m) => [m.id, m]))
  for (const [id, levels] of families) {
    const plain = plains.get(id)
    const alone = levels.length < 2 && !(plain && LEVEL_NAME.test(levels[0].name ?? ""))
    if (alone || new Set(levels.map((l) => l.effort)).size !== levels.length || levels.some(saysOther) || (plain && saysOther(plain))) families.delete(id)
  }
  const models = []
  const routes = new Map()
  const familyOf = new Map()
  for (const [id, levels] of families) for (const l of [{ id }, ...levels]) familyOf.set(l.id, id)
  for (const m of rows) {
    const id = familyOf.get(m.id)
    if (!id) {
      models.push({ id: m.id, name: m.name })
      continue
    }
    if (routes.has(id)) continue
    const levels = [...families.get(id)].sort((a, b) => EFFORT_ORDER.indexOf(a.effort) - EFFORT_ORDER.indexOf(b.effort))
    const efforts = levels.map((l) => l.effort)
    const plain = plains.get(id)
    const usual = efforts.includes("high") ? "high" : efforts.at(-1)
    const named = plain?.name && plain.name !== id ? plain : levels.find((l) => l.effort === usual)
    const name = String(named.name ?? "").replace(LEVEL_NAME, "").trim()
    models.push({ id, name: name && name !== named.id ? name : id, variants: efforts, former: levels.map((l) => l.id) })
    routes.set(id, { byEffort: new Map([...levels.map((l) => [l.effort, l.id]), ...(plain ? [["", id]] : [])]), efforts, defaultEffort: plain ? "" : usual })
  }
  return { models, routes }
}

// effortOf is the level a request asks for, "" for none: what magpie says
// the agent asked for (X-Magpie-Effort, said) first, then the body's own.
// Thinking turned off ("none", "off", thinking disabled) asks for the
// least there is.
export function effortOf(body, said = "") {
  const level = levelSaid(body, said)
  return level === "off" ? "minimal" : level
}

// levelSaid is effortOf with "off" for thinking turned off
function levelSaid(body, said) {
  const words = [said, body?.reasoning_effort, body?.reasoningEffort, body?.reasoning?.effort]
  for (const w of words) {
    const e = String(w ?? "").trim().toLowerCase()
    if (!e) continue
    if (e === "none" || e === "off") return "off"
    if (e === "ultra") return "max"
    if (EFFORT_ORDER.includes(e)) return e
  }
  if (body?.thinking?.type === "disabled") return "off"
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
// request asks for, or its default. Thinking turned off names no level where
// agy lists the id without one: that id runs, as it did. list is the
// account's `agy models` as kept; with none kept, model is run as it is.
export function agyModelOf(model, list, body, said = "") {
  if (!model || !Array.isArray(list)) return model
  const route = foldModels(list).routes.get(model)
  if (!route) return model
  const asked = route.defaultEffort || levelSaid(body, said) !== "off" ? effortOf(body, said) : ""
  return route.byEffort.get(asked ? closestEffort(asked, route.efforts) : route.defaultEffort)
}
