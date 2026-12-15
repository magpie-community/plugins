// Account-driven catalog: a couple of presets plus whatever the live
// OpenAI-compatible server currently lists. Not a models.dev snapshot.
// hfRepo / hfFile are Hugging Face GGUF sources the runtime downloads on a
// fresh Colab VM (official Qwen repos). llama-server -m needs a file, not a
// repo id; split GGUFs are the 00001 shard (the rest sit beside it).

export const DEFAULT_PRESET = "t4-small"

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
    name: "T4 small (Qwen2.5 1.5B GGUF Q4_K_M)",
    gpu: "T4",
    engine: "llamacpp",
    hfRepo: "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
    hfFile: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
    modelFile: "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
    limit: { context: 16384, output: 4096 },
  },
  "l4-mid": {
    id: "l4-mid",
    name: "L4 mid (Qwen2.5 7B GGUF Q4_K_M)",
    gpu: "L4",
    engine: "llamacpp",
    hfRepo: "Qwen/Qwen2.5-7B-Instruct-GGUF",
    // Official Qwen splits this quant across two shards; llama.cpp loads the
    // rest from the same directory as 00001.
    hfFile: "qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf",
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
  return Object.fromEntries(Object.values(PRESETS).map((p) => [p.id, row(p.id, p.name, {
    limit: p.limit,
    gpu: p.gpu,
    engine: p.engine,
    modelFile: p.modelFile,
    hfRepo: p.hfRepo,
    hfFile: p.hfFile,
  })]))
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

function looksLikeHfRepo(value) {
  return typeof value === "string" && /^[\w.-]+\/[\w.-]+$/.test(value) && !value.endsWith(".gguf")
}

export function resolvePreset(modelId, overrides = {}) {
  const preset = PRESETS[modelId] || {}
  const modelFile = overrides.modelFile || preset.modelFile || ""
  const hfRepo = overrides.hfRepo || preset.hfRepo || (looksLikeHfRepo(modelFile) ? modelFile : "")
  const hfFile = overrides.hfFile || preset.hfFile || ""
  const engine = overrides.engine || preset.engine || "auto"
  const fallback = engine === "attached" ? {} : PRESETS[DEFAULT_PRESET]
  return {
    id: PRESETS[modelId] ? modelId : undefined,
    gpu: overrides.gpu || preset.gpu || fallback.gpu || "T4",
    engine,
    modelFile: modelFile || (engine === "attached" ? "" : fallback.modelFile || ""),
    hfRepo: hfRepo || (engine === "attached" ? "" : fallback.hfRepo || ""),
    hfFile: hfFile || (engine === "attached" ? "" : fallback.hfFile || ""),
  }
}

// The runtime preset a model id runs on. `session-current`, a live id or no
// id runs on `fallback` when that is a runtime preset, else on t4-small.
export function runtimePreset(model, fallback) {
  const runs = (id) => typeof id === "string" && id !== "session-current" && Object.hasOwn(PRESETS, id)
  if (runs(model)) return model
  return runs(fallback) ? fallback : DEFAULT_PRESET
}
