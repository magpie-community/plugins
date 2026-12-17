// Magpie generates an agent's files from the built-in agent kind (codex,
// claude, ...), so the embedded model pickers/catalog hold every model that
// kind shows. A generated plugin agent (codex-ssh, claude-ssh, ...) may be
// narrowed to a different model list on the Agents page. Filter the generated
// model lists to that agent's own visible models before merging/writing.

function keepKeys(obj, allowed) {
  const out = {}
  let changed = false
  for (const [k, v] of Object.entries(obj)) {
    if (allowed.has(k)) out[k] = v
    else changed = true
  }
  return { out, changed }
}

export function filterGeneratedFiles(files, allowedModelIds) {
  if (!Array.isArray(files) || !Array.isArray(allowedModelIds)) return files
  const allowed = new Set(allowedModelIds.map((v) => (typeof v === "string" ? v : v?.id)).filter(Boolean).map(String))
  return files.map((f) => {
    if (!f || typeof f.content !== "string") return f
    try {
      if (f.path === ".codex/magpie-models.json") {
        const doc = JSON.parse(f.content)
        if (!Array.isArray(doc?.models)) return f
        const kept = doc.models.filter((m) =>
          allowed.has(String(m?.slug ?? m?.id ?? m?.model ?? m?.name ?? ""))
        )
        if (kept.length === doc.models.length) return f
        return { ...f, content: JSON.stringify({ ...doc, models: kept }, null, 1) + "\n" }
      }
      if (f.path === ".claude/settings.json") {
        const doc = JSON.parse(f.content)
        const opts = doc?.modelPicker?.options
        if (!Array.isArray(opts)) return f
        const kept = opts.filter((o) => allowed.has(String(o?.model ?? "").replace(/\[1m\]$/i, "")))
        if (kept.length === opts.length) return f
        return {
          ...f,
          content: JSON.stringify({ ...doc, modelPicker: { ...doc.modelPicker, options: kept } }, null, 2) + "\n",
        }
      }
      if (f.path === ".config/opencode/opencode.json") {
        const doc = JSON.parse(f.content)
        const models = doc?.provider?.magpie?.models
        if (!models || typeof models !== "object" || Array.isArray(models)) return f
        const { out, changed } = keepKeys(models, allowed)
        if (!changed) return f
        return {
          ...f,
          content: JSON.stringify(
            { ...doc, provider: { ...doc.provider, magpie: { ...doc.provider.magpie, models: out } } },
            null,
            2
          ) + "\n",
        }
      }
    } catch {}
    return f
  })
}
