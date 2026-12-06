// Account-driven catalog: a couple of presets plus whatever the live
// OpenAI-compatible server currently lists. Not a models.dev snapshot.

export const PRESETS = {
  "session-current": {
    id: "session-current",
    name: "Current session model",
    gpu: undefined,
    engine: "auto",
    limit: { context: 32768, output: 8192 },
  },
  "t4-small": {
    id: "t4-small",
    name: "T4 small (Qwen2.5 1.5B GGUF)",
    gpu: "T4",
    engine: "llamacpp",
    modelFile: "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
    limit: { context: 16384, output: 4096 },
  },
  "l4-mid": {
    id: "l4-mid",
    name: "L4 mid (Qwen2.5 7B GGUF)",
    gpu: "L4",
    engine: "llamacpp",
    modelFile: "Qwen/Qwen2.5-7B-Instruct-GGUF",
    limit: { context: 32768, output: 8192 },
  },
}

function row(id, name, extra = {}) {
  return {
    id,
    name: name || id,
    reasoning: false,
    tool_call: true,
    limit: extra.limit ?? { context: 0, output: 0 },
    modalities: { input: ["text"], output: ["text"] },
    capabilities: {
      reasoning: false,
      toolcall: true,
      attachment: false,
      input: { text: true, image: false },
      output: { text: true },
    },
    ...extra,
  }
}

export function seedModels() {
  return Object.fromEntries(Object.values(PRESETS).map((p) => [p.id, row(p.id, p.name, { limit: p.limit })]))
}

export function liveIds(body) {
  const data = body?.data
  if (!Array.isArray(data)) return null
  const ids = data.map((m) => (typeof m?.id === "string" ? m.id : "")).filter(Boolean)
  return ids
}

export function mergeModels(live, previous = {}) {
  const out = { ...seedModels() }
  for (const id of live ?? []) {
    if (out[id]) continue
    const kept = previous[id]
    out[id] = row(id, kept?.name || id, { limit: kept?.limit })
  }
  return out
}
