// The thinking configuration a Gemini model takes, as Vertex AI holds it.
//
// A Gemini 3 or later model is asked at a level: it turns a budget away
// ("Thinking budget is not supported for this model. Use thinking level
// instead."). A Gemini 2.5 model is asked at a budget in its own range: it
// turns a level away ("thinking_level is not supported by this model"). A
// Gemini before 2.5 doesn't think.
//
// These are magpie's own rules for the requests it builds for its own
// Vertex row (internal/gateway/vertex.go, vertexThinking). A plugin's
// requests never pass through that gateway — magpie hands a plugin's request
// on as it is — so the plugin holds them itself, for every request it sends: a
// regular call and the Test button's probe alike (#2791).
//
// A request that leaves the model no room to think is asked at the least
// thinking the model takes, or it answers nothing. The room is the one the
// smallest request magpie makes leaves: sixteen tokens for the answer,
// which a model's own thinking doesn't fit in ("left untold it thinks at
// medium, past the 16 tokens", magpie's own Vertex test asks it at the
// least thinking for that reason).

// The levels a Gemini 3 or later model takes, weakest first. "minimal" is
// not among them: a model that doesn't take it answers 400 "Thinking
// level is unsupported: THINKING_LEVEL_MINIMAL" (gemini-3.8-flash), so it
// goes as "low".
const LEVELS = ["low", "medium", "high", "xhigh"]

// The budget each level names, as magpie's gateway reads a level (its
// budgetOf): low 4096, medium 10000, high 24000, xhigh and max 32000.
const BUDGETS = { low: 4096, medium: 10000, high: 24000, xhigh: 32000, max: 32000 }

// The room the smallest request leaves: sixteen tokens for the answer.
const ROOM = 16

// The level a budget names, the way round: the level whose budget the
// number falls in. A budget above the highest level's is asked at "high":
// every Gemini 3 takes low to high, and only a Gemini 4 Hydrogen takes
// xhigh, which this plugin doesn't know of.
function levelOf(budget) {
  if (budget <= BUDGETS.low) return "low"
  if (budget <= BUDGETS.medium) return "medium"
  return "high"
}

// The budgets a Gemini 2.5 takes, as Google's model reference gives them:
// the one that turns its thinking off, its least where it can't be, and
// its range (magpie's vertexBudgets).
function budgetsOf(model) {
  if (model.startsWith("gemini-2.5-pro")) return { off: 128, least: 128, most: 32768 }
  if (model.startsWith("gemini-2.5-flash-lite")) return { off: 0, least: 512, most: 24576 }
  return { off: 0, least: 1, most: 24576 }
}

// thinkingFor is the thinking configuration the model in the path takes:
// a level for a Gemini 3 or later (and for an id that names no
// generation, gemini-helium among them), a budget for a 2.5, and null
// for a model that doesn't think — or isn't a Gemini at all — whose request
// is left as it came.
export function thinkingFor(model) {
  const m = String(model ?? "").toLowerCase()
  if (!m.startsWith("gemini-")) return null
  if (m.startsWith("gemini-1") || m.startsWith("gemini-2.0")) return null
  if (m.startsWith("gemini-2.5")) return { kind: "budget", ...budgetsOf(m) }
  return { kind: "level" }
}

// clamp is a budget in the model's own range: its least where it can't be
// smaller, its most where it can't be bigger. The budget that turns the
// thinking off is the model's own, which is what a model that can't stop
// takes instead.
function clamp(budget, want) {
  if (budget === 0) return want.off
  return Math.min(Math.max(budget, want.least), want.most)
}

// noRoom is whether the request leaves the model no room to think: it
// asks for no more answer than the smallest request magpie makes leaves.
function noRoom(generationConfig) {
  const tokens = generationConfig?.maxOutputTokens
  return typeof tokens === "number" && tokens <= ROOM
}

// levelConfig is the thinking configuration a Gemini 3 or later model takes:
// the level it was asked at, the one a budget names, or the least it takes
// when nothing was asked for and the request leaves no room to think. A
// budget of -1 is the model's own choice, which it thinks at medium.
function levelConfig(said, level, budget, room) {
  const out = {}
  if (said?.includeThoughts !== undefined) out.includeThoughts = said.includeThoughts
  if (level) {
    const l = level === "minimal" ? "low" : level
    if (!LEVELS.includes(l)) return null
    out.thinkingLevel = l
    return out
  }
  if (budget !== null) {
    out.thinkingLevel = budget < 0 ? "medium" : budget === 0 ? "low" : levelOf(budget)
    return out
  }
  if (!room) return null
  out.thinkingLevel = "low"
  return out
}

// budgetConfig is the thinking configuration a Gemini 2.5 takes: the budget
// it was asked at, the one a level names, or the least it takes when
// nothing was asked for and the request leaves no room to think — which
// turns the thinking off where the model can ("include_thoughts is only
// enabled when thinking is enabled").
function budgetConfig(said, level, budget, want, room) {
  const out = {}
  if (level) {
    const b = clamp(BUDGETS[level] ?? BUDGETS.medium, want)
    if (b === 0) return null
    if (said?.includeThoughts !== undefined) out.includeThoughts = said.includeThoughts
    out.thinkingBudget = b
    return out
  }
  if (budget !== null) {
    const b = clamp(budget, want)
    if (said?.includeThoughts !== undefined && b !== 0) out.includeThoughts = said.includeThoughts
    out.thinkingBudget = b
    return out
  }
  if (!room) return null
  out.thinkingBudget = want.off
  return out
}

// same is whether a thinking configuration says what the request already
// said: the same fields, whatever order they were written in.
function same(said, next) {
  if (!said) return Object.keys(next).length === 0
  const keys = Object.keys(said)
  if (keys.length !== Object.keys(next).length) return false
  return keys.every((key) => said[key] === next[key])
}

// prepareThinking is the request's thinking configuration the way the
// model in the path takes it. The caller's body is never changed: the
// new one is a copy of it. changed says whether anything was rewritten.
export function prepareThinking(body, model) {
  const want = thinkingFor(model)
  if (!want || !body || typeof body !== "object" || Array.isArray(body)) return { body, changed: false }
  const gen = body.generationConfig && typeof body.generationConfig === "object" ? body.generationConfig : null
  const said = gen?.thinkingConfig && typeof gen.thinkingConfig === "object" ? gen.thinkingConfig : null
  const budget = typeof said?.thinkingBudget === "number" ? said.thinkingBudget : null
  const level = typeof said?.thinkingLevel === "string" ? said.thinkingLevel.trim().toLowerCase() : null
  const room = noRoom(gen)
  const next = want.kind === "level"
    ? levelConfig(said, level, budget, room)
    : budgetConfig(said, level, budget, want, room)
  if (!next || same(said, next)) return { body, changed: false }
  return { body: { ...body, generationConfig: { ...(gen ?? {}), thinkingConfig: next } }, changed: true }
}
