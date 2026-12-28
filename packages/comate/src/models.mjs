export const EFFORT_ORDER = ["low", "medium", "high", "max"]
export const DEFAULT_CONTEXT = 128_000
export const DEFAULT_OUTPUT = 32_000

export function parsePositiveNumber(value) {
  const num = typeof value === "string"
    ? Number(value.trim().replace(/^[x×]\s*|\s*[x×]$/gi, ""))
    : value
  return typeof num === "number" && Number.isFinite(num) && num > 0 ? num : 0
}

export function contextTokens(maxContextWindowK) {
  return Math.round(parsePositiveNumber(maxContextWindowK) * 1000)
}

export function levelsOf(model) {
  const raw = model?.effortConfig?.levels
  if (!Array.isArray(raw)) return []
  return raw
    .map((level) => (typeof level === "string" ? level : level?.value))
    .filter((v) => typeof v === "string" && v.length > 0)
}

export function profileOf(model) {
  const id = model?.modelId ?? model?.id
  const auto = model?.requestType === "COMATE_DEFAULT_MODE"
  const levels = levelsOf(model)
  const def = model?.effortConfig?.defaultLevel
  const ctx = contextTokens(model?.maxContextWindow)
  const ratioRaw = typeof model?.ratio === "string" ? model.ratio.trim() : ""
  const rate = parsePositiveNumber(model?.ratio)
  return {
    id,
    name: model?.displayName || id,
    auto,
    context: ctx || DEFAULT_CONTEXT,
    output: DEFAULT_OUTPUT,
    thinking: !auto && model?.supportThinking === true,
    switchable: model?.thinkingConfig?.switchable === true,
    levels,
    defaultLevel: levels.includes(def) ? def : levels[0],
    image: model?.supportImage === true,
    rate,
    ratioText: ratioRaw || (rate > 0 ? `${rate}x` : ""),
  }
}

export function effortsOf(profile) {
  if (!profile?.thinking) return []
  if (!profile.levels.length && !profile.switchable) return []
  const lv = profile.levels.length ? profile.levels : ["high"]
  return profile.switchable ? ["none", ...lv] : lv
}

export function clampLevel(asked, levels) {
  if (!levels.length) return undefined
  if (levels.includes(asked)) return asked
  const want = EFFORT_ORDER.indexOf(asked)
  if (want < 0) return undefined
  const below = levels.filter((l) => EFFORT_ORDER.indexOf(l) >= 0 && EFFORT_ORDER.indexOf(l) <= want)
  return below.length ? below[below.length - 1] : levels[0]
}

export function budgetEffort(budget) {
  const b = Number(budget)
  if (b === -1 || !Number.isFinite(b)) return ""
  if (b <= 0) return "none"
  if (b <= 1024) return "low"
  if (b <= 8192) return "medium"
  if (b <= 24576) return "high"
  return "max"
}

export function askedEffort(body, headerEffort) {
  let e = String(headerEffort ?? "").trim().toLowerCase()
  if (!e) e = String(body?.reasoning_effort ?? body?.reasoning?.effort ?? "").trim().toLowerCase()
  if (!e && body?.thinking && typeof body.thinking === "object") {
    const t = body.thinking
    e = t.type === "disabled" ? "none" : t.type === "enabled" ? budgetEffort(t.budget_tokens) : ""
  }
  if (e === "auto" || e === "default") e = ""
  if (e === "xhigh") e = "max"
  if (e === "minimal") e = "low+off"
  return e || undefined
}

export function resolveThinking(profile, asked) {
  if (!profile || !profile.id || profile.auto || !profile.thinking) return {}
  const off = asked === "none" || asked === "low+off"
  const want = asked === "low+off" ? "low" : asked
  const out = {}
  if (profile.switchable) out.thinkingEnabled = asked ? !off : true
  if (profile.levels.length) out.effort = (want && !off && clampLevel(want, profile.levels)) || profile.defaultLevel
  return out
}

export function thinkingFor(body, modelInfo, effortHeader) {
  if (!modelInfo) return {}
  return resolveThinking(profileOf(modelInfo), askedEffort(body, effortHeader))
}

export function toMagpieModel(rawModel, { baseUrl } = {}) {
  const p = profileOf(rawModel)
  if (!p.id) return undefined
  const efforts = effortsOf(p)
  const variants = efforts.length
    ? Object.fromEntries(efforts.map((e) => [e, { reasoningEffort: e }]))
    : undefined

  return {
    id: p.id,
    name: p.name,
    attachment: p.image,
    reasoning: p.thinking,
    tool_call: true,
    ...(p.rate > 0 ? { rate: p.rate, ratio: p.ratioText } : {}),
    limit: {
      context: p.context,
      output: p.output,
    },
    api: {
      url: baseUrl || "https://comate.baidu.com/baidu-comate-bridge/v1",
      npm: "@ai-sdk/openai-compatible",
    },
    capabilities: {
      temperature: false,
      reasoning: p.thinking,
      attachment: p.image,
      toolcall: true,
      input: {
        text: true,
        image: p.image,
        audio: false,
        video: false,
        pdf: false,
      },
      output: {
        text: true,
      },
      interleaved: false,
    },
    ...(variants ? { variants } : {}),
  }
}
