// MiniMax Design (design.minimax.io) as a magpie agent — macOS edition.
//
// MiniMax Design's custom text models live in a plain JSON file:
//   macOS: ~/Library/Application Support/@hilo/desktop/hub-config.json
//   (Electron userData for the app's package name @hilo/desktop)
// under config.customModels.<entry-id>, each entry shaped like:
//   { protocol, providerName, baseUrl, apiKey, models: [{ id, contextWindow, maxOutputTokens, reasoningLevels }] }
// protocols Design understands: "openai-compatible" | "openai-responses" | "anthropic"
// magpie's gateway serves all three, so this plugin writes entries pointing
// at magpie's OpenAI-compatible endpoint, and refreshes the model list
// automatically whenever magpie's models change (magpie re-calls connect).
//
// Design picks its model in its own UI, so this agent has no `model` key:
// the row is a switch, and connect is called without a model.
//
// macOS only: this is the macOS edition of the Windows-only
// @magpie-community/agent-minimax-design package. The `config` and `dir`
// fields below use macOS paths; the original package's $APPDATA /
// $LOCALAPPDATA paths expand to nowhere on macOS. See COMPATIBILITY.md.
export const agent = {
  id: "minimax-design",
  name: "MiniMax Design",
  aliases: ["hilo"],
  icon: "https://design.minimax.io/favicon.ico",
  config: "~/Library/Application Support/@hilo/desktop/hub-config.json",
  format: "json",
  dir: "/Applications/MiniMax Design.app",
  notice:
    "Quit MiniMax Design before connecting, restart it after（连接前退出、连接后重启）",
}

// Design's model menu knows these reasoning levels; anything else magpie
// offers (none, minimal) is dropped rather than passed through.
const DESIGN_LEVELS = ["low", "medium", "high", "xhigh", "max"]

// Design 4.0's own validator rejects a provider with more than 50 models
// ("Add between 1 and 50 models."), so a larger catalogue is split into
// successive user-custom-magpie[-N] entries rather than truncated.
const DESIGN_MODEL_LIMIT = 50

// Design's validator also rejects a model whose contextWindow or
// maxOutputTokens is not a positive safe integer, or whose output exceeds
// its context; ids with whitespace/control characters or the reserved
// __hub_reasoning__ prefix are rejected too. Such models are omitted, not
// written as an invalid entry.
function toDesignModel(m) {
  if (!m || typeof m.id !== "string" || !m.id) return null
  if (m.id.startsWith("__hub_reasoning__") || /[\s\u0000-\u001f]/.test(m.id)) return null
  if (!Number.isSafeInteger(m.context) || m.context <= 0) return null
  if (!Number.isSafeInteger(m.output) || m.output <= 0 || m.output > m.context) return null
  const levels = (m.efforts || []).filter((l) => DESIGN_LEVELS.includes(l))
  const out = { id: m.id, contextWindow: m.context, maxOutputTokens: m.output }
  if (levels.length) out.reasoningLevels = [...new Set(levels)]
  return out
}

export function connect({ gateway, models }) {
  const list = []
  const seen = new Set()
  for (const m of models || []) {
    const d = toDesignModel(m)
    if (!d || seen.has(d.id)) continue
    seen.add(d.id)
    list.push(d)
  }
  if (!list.length) throw new Error("MiniMax Design needs a model with a valid ID and valid context and output limits.")

  // The entry goes as one key holding the whole object, so switching the
  // agent off removes the entry itself — not five dotted keys whose emptied
  // parent ("user-custom-magpie": {}) would stay behind in the file.
  // Past Design's 50-model limit, further whole entries take the overflow
  // (user-custom-magpie-2, ...), all in the same shape so disconnect takes
  // every one of them out whole as well.
  const entries = {}
  for (let offset = 0; offset < list.length; offset += DESIGN_MODEL_LIMIT) {
    const suffix = offset === 0 ? "" : `-${offset / DESIGN_MODEL_LIMIT + 1}`
    entries[`config.customModels.user-custom-magpie${suffix}`] = {
      protocol: "openai-compatible",
      providerName: "Magpie",
      baseUrl: gateway.v1,
      apiKey: gateway.key,
      models: list.slice(offset, offset + DESIGN_MODEL_LIMIT),
    }
  }
  return entries
}
