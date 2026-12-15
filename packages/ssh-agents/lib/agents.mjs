// Agent definitions, config summaries read over SSH, and the per-agent
// merges that write Magpie's connection into existing config files.

import { getTopLevelRaw, getTableRaw, getKeyRawInTable, setTopLevelKey, setTable, setKeyInTable, tableEntries, topLevelEntries } from "./toml.mjs"
import { parseJsonc } from "./jsonc.mjs"

export const AGENTS = [
  {
    id: "claude",
    name: "Claude Code",
    bin: "claude",
    configPath: "~/.claude/settings.json",
    effort: false,
    detect: (exists) => !!exists[".claude"],
  },
  {
    id: "codex",
    name: "Codex",
    bin: "codex",
    configPath: "~/.codex/config.toml",
    effort: true,
    detect: (exists) => !!exists[".codex"],
  },
  {
    id: "opencode",
    name: "OpenCode",
    bin: "opencode",
    configPath: "~/.config/opencode/opencode.json",
    effort: false,
    detect: (exists) => !!(exists[".config/opencode/opencode.json"] || exists[".config/opencode/opencode.jsonc"]),
  },
  {
    id: "grok",
    name: "Grok Build",
    bin: "grok",
    configPath: "~/.grok/config.toml",
    effort: true,
    detect: (exists) => !!exists[".grok"],
  },
  {
    id: "dsh",
    name: "DeepSeek Harness",
    bin: "dsh",
    configPath: "~/.dsh/profiles/web/cordis.patch.yml",
    effort: false,
    freshOnly: true,
    detect: (exists) => !!exists[".dsh"],
  },
]

export function agentDefinition(id) {
  return AGENTS.find((a) => a.id === id) || null
}

export function parseManifest(text) {
  const empty = { version: 1, agents: {} }
  if (!text) return empty
  try {
    const doc = JSON.parse(text)
    if (doc && typeof doc === "object" && doc.agents && typeof doc.agents === "object" && !Array.isArray(doc.agents)) {
      return { version: 1, agents: doc.agents }
    }
  } catch {}
  return empty
}

function str(v) {
  return typeof v === "string" ? v.trim() : ""
}

function safeJson(text) {
  if (typeof text !== "string") return null
  try {
    const v = JSON.parse(text)
    return v && typeof v === "object" && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

function opencodeDocs(files) {
  const out = []
  for (const p of [".config/opencode/opencode.jsonc", ".config/opencode/opencode.json"]) {
    const t = files[p]
    if (!t) continue
    try {
      const doc = parseJsonc(t)
      if (doc && typeof doc === "object" && !Array.isArray(doc)) out.push({ path: p, doc })
    } catch {}
  }
  return out
}

// summarizeAgent reads the agent's own config text and reports what it is on.
// This is display data and a quick "is it linked to a Magpie" check; the
// authoritative state of our own files is the remote manifest.
export function summarizeAgent(id, files) {
  if (id === "claude") {
    const doc = safeJson(files[".claude/settings.json"]) || {}
    const env = doc.env && typeof doc.env === "object" ? doc.env : {}
    const rawModel = str(doc.model) || str(env.ANTHROPIC_MODEL)
    const modelId = rawModel.replace(/\[1m\]$/i, "")
    const baseUrl = str(env.ANTHROPIC_BASE_URL)
    return {
      connected: !!(modelId || baseUrl),
      model: modelId,
      rawModel,
      effort: "",
      baseUrl,
      provider: baseUrl ? "custom" : "",
      notes: "",
    }
  }
  if (id === "codex") {
    const text = files[".codex/config.toml"] || ""
    if (!text.trim()) return { connected: false, model: "", rawModel: "", effort: "", baseUrl: "", provider: "", notes: "" }
    const root = topLevelEntries(text)
    const prov = tableEntries(text, "model_providers.magpie")
    const model = str(root.model)
    const provider = str(root.model_provider)
    const baseUrl = str(prov.base_url) || str(root.openai_base_url)
    return {
      connected: !!(model || baseUrl),
      model,
      rawModel: model,
      effort: str(root.model_reasoning_effort),
      baseUrl,
      provider: provider || (baseUrl ? "custom" : ""),
      notes: "",
    }
  }
  if (id === "opencode") {
    const docs = opencodeDocs(files)
    if (!docs.length) return { connected: false, model: "", rawModel: "", effort: "", baseUrl: "", provider: "", notes: "" }
    const pick =
      docs.find((d) => d.doc.model || d.doc.provider?.magpie) || docs[0]
    const doc = pick.doc
    const rawModel = str(doc.model)
    const modelId = rawModel.startsWith("magpie/") ? rawModel.slice(7) : rawModel
    let baseUrl = ""
    let provider = ""
    if (rawModel.startsWith("magpie/")) {
      provider = "magpie"
      baseUrl = str(doc.provider?.magpie?.options?.baseURL || doc.provider?.magpie?.options?.baseUrl)
    } else if (rawModel) {
      provider = rawModel.split("/")[0] || ""
      baseUrl = str(doc.provider?.[provider]?.options?.baseURL || doc.provider?.[provider]?.options?.baseUrl)
    }
    if (!baseUrl) baseUrl = str(doc.provider?.magpie?.options?.baseURL || doc.provider?.magpie?.options?.baseUrl)
    return {
      connected: !!(rawModel || baseUrl),
      model: modelId,
      rawModel,
      effort: "",
      baseUrl,
      provider,
      notes: docs.length > 1 ? "同时存在 opencode.json 与 opencode.jsonc" : "",
    }
  }
  if (id === "grok") {
    const text = files[".grok/config.toml"] || ""
    if (!text.trim()) return { connected: false, model: "", rawModel: "", effort: "", baseUrl: "", provider: "", notes: "" }
    const models = tableEntries(text, "models")
    const def = str(models.default)
    let modelId = def
    let provider = ""
    if (def.startsWith("magpie/")) {
      modelId = def.slice(7)
      provider = "magpie"
    }
    const entry = def ? tableEntries(text, `model."${def}"`) : {}
    return {
      connected: !!def,
      model: modelId,
      rawModel: def,
      effort: str(models.default_reasoning_effort),
      baseUrl: str(entry.base_url),
      provider,
      notes: "",
    }
  }
  if (id === "dsh") {
    const text = files[".dsh/settings.yaml"] || files[".dsh/profiles/web/cordis.patch.yml"] || ""
    const m = /^\s*baseURL:\s*["']?([^"'\s#]+)/m.exec(text)
    return {
      connected: !!m,
      model: "",
      rawModel: "",
      effort: "",
      baseUrl: m ? m[1] : "",
      provider: /apiKeyEnv:\s*MAGPIE_GATEWAY_KEY/.test(text) ? "magpie" : "",
      notes: "",
    }
  }
  return { connected: false, model: "", rawModel: "", effort: "", baseUrl: "", provider: "", notes: "" }
}

// ── merges: take what Magpie's `agent config` generated and fold it into the
// user's existing config files, keeping everything Magpie doesn't own. ─────

function existingText(existing, path) {
  const e = existing?.[path]
  if (!e || !e.exists) return null
  if (typeof e.content !== "string") throw new Error(`${path} 太大或无法读取，已停止写入`)
  return e.content
}

export function mergeClaude(existing, genFiles) {
  const genSettings = genFiles.find((f) => f.path === ".claude/settings.json")
  const genOnboard = genFiles.find((f) => f.path === ".claude.json")
  if (!genSettings) throw new Error("Magpie 没有返回 Claude 的配置文件")

  const curText = existingText(existing, ".claude/settings.json")
  let cur = {}
  if (curText !== null && curText.trim() !== "") {
    try {
      cur = JSON.parse(curText)
      if (!cur || typeof cur !== "object" || Array.isArray(cur)) throw new Error("not an object")
    } catch {
      throw new Error("~/.claude/settings.json 不是合法的 JSON 对象，已停止写入")
    }
  }
  const gen = JSON.parse(genSettings.content)
  const merged = { ...cur }
  if (gen.model !== undefined) merged.model = gen.model
  if (gen.modelPicker !== undefined) merged.modelPicker = gen.modelPicker
  const curEnv = cur.env && typeof cur.env === "object" && !Array.isArray(cur.env) ? cur.env : {}
  merged.env = { ...curEnv, ...(gen.env || {}) }

  const out = [{ path: ".claude/settings.json", content: JSON.stringify(merged, null, 2) + "\n", mode: "0644" }]

  if (genOnboard) {
    const onboardEntry = existing?.[".claude.json"]
    if (!onboardEntry || !onboardEntry.exists) {
      out.push({ path: ".claude.json", content: genOnboard.content, mode: "0644" })
    } else if (typeof onboardEntry.content === "string") {
      try {
        const doc = JSON.parse(onboardEntry.content)
        if (doc && typeof doc === "object" && doc.hasCompletedOnboarding !== true) {
          doc.hasCompletedOnboarding = true
          out.push({ path: ".claude.json", content: JSON.stringify(doc, null, 2) + "\n", mode: "0644" })
        }
      } catch {
        // Leave an unreadable ~/.claude.json alone; Claude still starts.
      }
    }
  }
  return out
}

export function mergeCodex(existing, genFiles, { effort } = {}) {
  const genConfig = genFiles.find((f) => f.path === ".codex/config.toml")
  const genModels = genFiles.find((f) => f.path === ".codex/magpie-models.json")
  if (!genConfig || !genModels) throw new Error("Magpie 没有返回 Codex 的配置文件")

  let text = existingText(existing, ".codex/config.toml") ?? ""
  const genText = genConfig.content
  for (const key of ["model_provider", "model_catalog_json", "model", "openai_base_url"]) {
    const raw = getTopLevelRaw(genText, key)
    if (raw !== null) text = setTopLevelKey(text, key, raw)
  }
  const provBody = getTableRaw(genText, "model_providers.magpie")
  if (provBody) text = setTable(text, "[model_providers.magpie]", provBody)
  const desktopRaw = getKeyRawInTable(genText, "desktop", "enabled-reasoning-efforts")
  if (desktopRaw) text = setKeyInTable(text, "[desktop]", "desktop", "enabled-reasoning-efforts", desktopRaw)
  if (effort) text = setTopLevelKey(text, "model_reasoning_effort", JSON.stringify(effort))

  return [
    { path: ".codex/config.toml", content: text, mode: "0644" },
    { path: ".codex/magpie-models.json", content: genModels.content, mode: "0644" },
  ]
}

export function mergeOpencode(existing, genFiles) {
  const genFile = genFiles.find((f) => f.path === ".config/opencode/opencode.json")
  if (!genFile) throw new Error("Magpie 没有返回 OpenCode 的配置文件")
  const genDoc = JSON.parse(genFile.content)

  // OpenCode may keep its config in opencode.jsonc and/or opencode.json. Edit
  // whichever exist (both, when both do), and create opencode.json otherwise.
  const existingTargets = [".config/opencode/opencode.jsonc", ".config/opencode/opencode.json"].filter(
    (p) => existing?.[p]?.exists
  )
  const targets = existingTargets.length ? existingTargets : [".config/opencode/opencode.json"]
  const out = []
  for (const path of targets) {
    const curText = existingText(existing, path)
    if (curText === null || curText.trim() === "") {
      out.push({ path, content: JSON.stringify(genDoc, null, 2) + "\n", mode: "0644" })
      continue
    }
    let cur
    try {
      cur = parseJsonc(curText)
      if (!cur || typeof cur !== "object" || Array.isArray(cur)) throw new Error("not an object")
    } catch {
      throw new Error(`~/${path} 不是合法的 JSON/JSONC 对象，已停止写入`)
    }
    const curProviders = cur.provider && typeof cur.provider === "object" && !Array.isArray(cur.provider) ? cur.provider : {}
    const merged = { ...cur, model: genDoc.model, provider: { ...curProviders, magpie: genDoc.provider.magpie } }
    out.push({ path, content: JSON.stringify(merged, null, 2) + "\n", mode: "0644" })
  }
  return out
}

export function grokModelBlock({ modelId, modelInfo, gatewayUrl, gatewayKey }) {
  const gw = String(gatewayUrl).replace(/\/+$/, "")
  const endpoints = Array.isArray(modelInfo?.nativeEndpoints) ? modelInfo.nativeEndpoints : []
  const useResponses = endpoints.length > 0 && !endpoints.includes("/v1/chat/completions") && endpoints.includes("/v1/responses")
  const body = [
    `model = ${JSON.stringify(modelId)}`,
    `name = ${JSON.stringify(modelInfo?.label || modelId)}`,
    `base_url = ${JSON.stringify(gw + "/v1")}`,
    `api_key = ${JSON.stringify(gatewayKey)}`,
    `api_backend = "${useResponses ? "responses" : "chat_completions"}"`,
  ]
  if (modelInfo?.context > 0) body.push(`context_window = ${Math.round(modelInfo.context)}`)
  const levels = Array.isArray(modelInfo?.reasoningLevels) ? modelInfo.reasoningLevels : []
  if (levels.length) body.push(`reasoning_efforts = [${levels.map((l) => JSON.stringify(l)).join(", ")}]`)
  return body
}

export function mergeGrok(existing, { modelId, modelInfo, gatewayUrl, gatewayKey, effort }) {
  let text = existingText(existing, ".grok/config.toml") ?? ""
  text = setKeyInTable(text, "[models]", "models", "default", JSON.stringify(`magpie/${modelId}`))
  if (effort) text = setKeyInTable(text, "[models]", "models", "default_reasoning_effort", JSON.stringify(effort))
  const body = grokModelBlock({ modelId, modelInfo, gatewayUrl, gatewayKey })
  text = setTable(text, `[model."magpie/${modelId}"]`, body)
  return [{ path: ".grok/config.toml", content: text, mode: "0644" }]
}

// Which existing files an agent's connect needs to read before merging.
export function readPathsForAgent(agentId) {
  switch (agentId) {
    case "claude":
      return [".claude/settings.json", ".claude.json"]
    case "codex":
      return [".codex/config.toml"]
    case "opencode":
      return [".config/opencode/opencode.json", ".config/opencode/opencode.jsonc"]
    case "grok":
      return [".grok/config.toml"]
    case "dsh":
      return [".dsh/settings.yaml", ".dsh/profiles/web/cordis.patch.yml", ".dsh/.env", ".dsh/.credentials.yaml"]
    default:
      return []
  }
}
