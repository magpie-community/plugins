// New API's 系统提示词 (a channel's system_prompt, with its "override"
// switch) as magpie gateway middleware, in each agent API's own place for
// it: Anthropic's system, Chat's first system or developer message,
// Responses' instructions, Gemini's systemInstruction.
//
//   {"system_prompt": "Answer in English.", "override": false,
//    "position": "append", "agents": [], "models": []}
//
// A request with no system prompt is given this one. One that has its own
// keeps it as it is, unless override is true: then this one is added
// before it ("prepend", New API's way) or after it ("append", the
// default, which keeps a prompt cache on the agent's own prompt). agents
// and models, when given, are the only agents and models it applies to.
//
// Instead of one prompt, options may hold rules: a list of the same
// objects, each with its own system_prompt, agents, models, override and
// position, so one agent gets one text and another agent another. Every
// matching rule applies, in list order; a rule that follows one that
// already added its text needs override to add its own, unless the
// request came with no system prompt at all, when every matching rule
// applies. A rule may also carry a persona, appended after its prompt
// under a "Persona:" heading, or stand alone as a persona-only rule.
// The single-object form above keeps working as one rule.
//
// A model in models is a prefix of the model's name: of the whole id
// magpie gives it ("google/gemini-3.8-flash"), or of the part after any of
// its provider segments ("gemini-3.8-flash" of it, or of
// "openrouter/google/gemini-3.8-flash"), case aside. An agent wired to
// magpie names its model magpie's way, provider first, so a bare model
// name never matched the whole id (@liucl on X, 11-09). A routing group's
// request names the group ("group/…") until it is routed: the model a
// member is asked is known only on each try (onProvider, ctx.provider), so
// a request onRequest didn't match is matched again there, and only the
// tries on a model in models get the prompt.

export function onRequest(body, ctx) {
  const rules = rulesOf(ctx.options || {})
  const model = String(body.model ?? ctx.model ?? "")
  // The model a try is sent to may not be the one the request names: a
  // routing group (named "group/…" or bare), a tier stand-in, an agent's
  // own stand-in. So when a wanted rule names models the request's own
  // model doesn't match, the whole list waits for onProvider, where it
  // is applied in list order against the member actually being tried.
  const pending = rules.some((r) => {
    const models = wanted(r, ctx) && modelsOf(r)
    return models && !matches(model, models)
  })
  if (pending) {
    if (ctx.state) {
      ctx.state.deferred = true
      ctx.state.model = model
    }
    return
  }
  return apply(body, ctx, rules, model)
}

// onProvider applies the deferred list to a group's try, in list order,
// matching model rules against the member actually being tried. Each try
// starts from the body onRequest left, so a member no rule matches is
// sent nothing.
export function onProvider(body, ctx) {
  if (!ctx.state?.deferred) return
  const p = ctx.provider || {}
  const model = String(p.model ?? "")
  if (!model) return
  const rules = rulesOf(ctx.options || {})
  const named = String(ctx.state.model ?? "")
  return apply(body, ctx, rules, model, p.id ? p.id + "/" + model : null, named)
}

// apply gives every rule matching the agent and the model, in list
// order. "Came with no system prompt" is decided once, from the body as
// it arrived: then every matching rule applies, override or not.
function apply(body, ctx, rules, model, altModel, namedModel) {
  const empty = !hasOwn(body, ctx)
  let out
  for (const rule of rules) {
    if (!wanted(rule, ctx)) continue
    const models = modelsOf(rule)
    if (models && !matches(model, models) && !(altModel && matches(altModel, models)) &&
        !(namedModel && matches(namedModel, models))) continue
    out = give(body, ctx, rule, empty) ?? out
  }
  return out
}

// rulesOf is the options as a list of rules: options.rules when it is a
// list, else the options themselves as the one rule they always were
function rulesOf(o) {
  if (Array.isArray(o.rules)) return o.rules.filter((r) => r && typeof r === "object")
  return [o]
}

// hasOwn: the request arrived with a system prompt of its own, in the
// protocol's own place for one
function hasOwn(body, ctx) {
  switch (ctx.protocol) {
    case "anthropic": {
      const s = body.system
      return !(s === undefined || s === null || s === "" || (Array.isArray(s) && !s.length))
    }
    case "chat": {
      const first = Array.isArray(body.messages) ? body.messages[0] : null
      return !!first && (first.role === "system" || first.role === "developer")
    }
    case "responses":
      return typeof body.instructions === "string" && !!body.instructions
    case "gemini": {
      // a plain string is the other spelling clients send (block-patterns
      // reads it too); it is the agent's own prompt all the same
      const s = body.systemInstruction || body.system_instruction
      return typeof s === "string" ? !!s : !!(s && Array.isArray(s.parts) && s.parts.length)
    }
  }
  return true
}

function wanted(o, ctx) {
  if (!textOf(o)) return false
  return !(Array.isArray(o.agents) && o.agents.length && !o.agents.includes(ctx.agent))
}

// modelsOf is the prefixes in models, lowercase; null when it names none
// (one naming only what isn't a prefix matches nothing)
function modelsOf(o) {
  if (!Array.isArray(o.models) || !o.models.length) return null
  return o.models.filter((m) => typeof m === "string").map((m) => m.toLowerCase())
}

// matches: a prefix begins the whole id or the part after one of its "/"
function matches(id, prefixes) {
  const s = id.toLowerCase()
  const starts = [0]
  for (let i = s.indexOf("/"); i >= 0; i = s.indexOf("/", i + 1)) starts.push(i + 1)
  return prefixes.some((m) => starts.some((at) => s.startsWith(m, at)))
}

// textOf is a rule's prompt and persona as one text, persona last under
// its heading; "" when the rule carries neither
function textOf(o) {
  const prompt = typeof o.system_prompt === "string" ? o.system_prompt : ""
  const persona = typeof o.persona === "string" ? o.persona : ""
  if (!persona) return prompt
  const headed = "Persona:\n" + persona
  return prompt ? prompt + "\n\n" + headed : headed
}

function give(body, ctx, o, empty) {
  const prompt = textOf(o)
  const before = o.position === "prepend"
  const over = !!o.override || !!empty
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
  if (typeof s === "string" && s) {
    if (!over) return
    const own = { text: s }
    const mine = { text: prompt }
    body[key] = { parts: before ? [mine, own] : [own, mine] }
    return body
  }
  if (!s || !Array.isArray(s.parts) || !s.parts.length) {
    body[key] = { parts: [{ text: prompt }] }
    return body
  }
  if (!over) return
  if (before) s.parts.unshift({ text: prompt })
  else s.parts.push({ text: prompt })
  return body
}
