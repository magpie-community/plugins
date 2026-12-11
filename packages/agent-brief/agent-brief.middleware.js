// agent-brief: a different supplementary system prompt per agent (or per
// model), as magpie gateway middleware. Where system-prompt gives every
// request the same brief, agent-brief holds a list of rules and each
// request gets the briefs of the rules it matches, in each API's own
// place for one: Anthropic's system, Chat's first system or developer
// message, Responses' instructions, Gemini's systemInstruction.
//
//   {"rules": [
//     {"agents": ["claude", "codex"], "system_prompt": "Be brief.",
//      "override": true, "position": "append"},
//     {"agents": ["dsh"], "system_prompt": "Report errors verbatim.",
//      "override": true}] }
//
// A rule may also carry a persona: who the agent is and how it speaks,
// kept apart from the brief's work discipline so either can change
// without touching the other. It is appended after the brief under its
// own heading, and a rule with only a persona is a persona-only rule.
//
// A rule matches when its agents (magpie's agent ids) and models (model
// name prefixes) both allow the request; either left out allows all.
// Every matching rule applies, in list order, so a common rule first and
// an agent's own rule after it layer in that order. A request with no
// system prompt is given a matching rule's; one that has its own keeps
// it, unless that rule's override is true, when its brief is added
// before it ("prepend") or after it ("append", the default, which keeps
// a prompt cache on the agent's own prompt).
//
// A model in models is a prefix of the model's name: of the whole id
// magpie gives it ("google/gemini-3.8-flash"), or of the part after any
// of its provider segments, case aside. A routing group's request names
// the group ("group/…") until it is routed, so a rule whose models the
// request didn't match is matched again on each provider try
// (onProvider, ctx.provider), and only tries on a named model get it.

export function onRequest(body, ctx) {
  const rules = rulesOf(ctx.options)
  if (!rules.length) return
  let out
  const given = []
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]
    if (!wanted(rule, ctx)) continue
    const models = modelsOf(rule)
    if (models && !matches(String(body.model ?? ctx.model ?? ""), models)) continue
    given.push(i)
    out = give(body, ctx, rule) ?? out
  }
  if (ctx.state) ctx.state.given = given
  return out
}

// onProvider gives the briefs of rules naming models to a try on such a
// model, when the request's own model wasn't one (a group's). Each try
// starts from the body onRequest left, so a member no rule names is
// sent none of those briefs.
export function onProvider(body, ctx) {
  const rules = rulesOf(ctx.options)
  if (!rules.length) return
  const p = ctx.provider || {}
  const model = String(p.model ?? "")
  if (!model) return
  const given = ctx.state?.given ?? []
  let out
  for (let i = 0; i < rules.length; i++) {
    if (given.includes(i)) continue
    const rule = rules[i]
    const models = modelsOf(rule)
    if (!models || !wanted(rule, ctx)) continue
    if (!matches(model, models) && !(p.id && matches(p.id + "/" + model, models))) continue
    out = give(body, ctx, rule) ?? out
  }
  return out
}

function rulesOf(options) {
  const rules = options?.rules
  return Array.isArray(rules) ? rules.filter((r) => r && typeof r === "object") : []
}

function wanted(rule, ctx) {
  if (!textOf(rule)) return false
  return !(Array.isArray(rule.agents) && rule.agents.length && !rule.agents.includes(ctx.agent))
}

// modelsOf is the prefixes in models, lowercase; null when it names none
// (one naming only what isn't a prefix matches nothing)
function modelsOf(rule) {
  if (!Array.isArray(rule.models) || !rule.models.length) return null
  return rule.models.filter((m) => typeof m === "string").map((m) => m.toLowerCase())
}

// matches: a prefix begins the whole id or the part after one of its "/"
function matches(id, prefixes) {
  const s = id.toLowerCase()
  const starts = [0]
  for (let i = s.indexOf("/"); i >= 0; i = s.indexOf("/", i + 1)) starts.push(i + 1)
  return prefixes.some((m) => starts.some((at) => s.startsWith(m, at)))
}

// textOf is a rule's brief and persona as one text, persona last under
// its heading; "" when the rule carries neither
function textOf(rule) {
  const brief = typeof rule.system_prompt === "string" ? rule.system_prompt : ""
  const persona = typeof rule.persona === "string" ? rule.persona : ""
  if (!persona) return brief
  const headed = "Persona:\n" + persona
  return brief ? brief + "\n\n" + headed : headed
}

function give(body, ctx, rule) {
  const prompt = textOf(rule)
  const before = rule.position === "prepend"
  const over = !!rule.override
  switch (ctx.protocol) {
    case "anthropic":
      return anthropic(body, prompt, over, before)
    case "chat":
      return chat(body, prompt, over, before)
    case "responses":
      return responses(body, prompt, over, before)
    case "gemini":
      return gemini(body, prompt, over, before)
  }
}

function anthropic(body, prompt, over, before) {
  const s = body.system
  if (s === undefined || s === null || s === "" || (Array.isArray(s) && !s.length)) {
    body.system = prompt
    return body
  }
  if (!over) return
  if (typeof s === "string") body.system = before ? prompt + "\n" + s : s + "\n" + prompt
  else if (Array.isArray(s)) {
    const block = { type: "text", text: prompt }
    if (before) s.unshift(block)
    else s.push(block)
  } else return
  return body
}

function chat(body, prompt, over, before) {
  if (!Array.isArray(body.messages)) return
  const first = body.messages[0]
  if (!first || (first.role !== "system" && first.role !== "developer")) {
    body.messages.unshift({ role: "system", content: prompt })
    return body
  }
  if (!over) return
  if (typeof first.content === "string") first.content = before ? prompt + "\n" + first.content : first.content + "\n" + prompt
  else if (Array.isArray(first.content)) {
    const part = { type: "text", text: prompt }
    if (before) first.content.unshift(part)
    else first.content.push(part)
  } else return
  return body
}

function responses(body, prompt, over, before) {
  const s = body.instructions
  if (typeof s !== "string" || !s) {
    body.instructions = prompt
    return body
  }
  if (!over) return
  body.instructions = before ? prompt + "\n" + s : s + "\n" + prompt
  return body
}

function gemini(body, prompt, over, before) {
  const key = body.system_instruction && !body.systemInstruction ? "system_instruction" : "systemInstruction"
  const s = body[key]
  if (!s || !Array.isArray(s.parts) || !s.parts.length) {
    body[key] = { parts: [{ text: prompt }] }
    return body
  }
  if (!over) return
  if (before) s.parts.unshift({ text: prompt })
  else s.parts.push({ text: prompt })
  return body
}
