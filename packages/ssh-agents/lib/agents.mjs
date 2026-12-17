// Agent definitions, config summaries read over SSH, and the per-agent
// merges that write Magpie's connection into existing config files.

import {
  getTopLevelRaw,
  getTableRaw,
  getKeyRawInTable,
  setTopLevelKey,
  setTable,
  setKeyInTable,
  delTopLevelKey,
  delKeyInTable,
  delTablesWithPrefix,
  tableEntries,
  topLevelEntries,
} from "./toml.mjs"
import { parseJsonc } from "./jsonc.mjs"
import { CODEX_SETTINGS, codexSettingToml } from "./codex-settings.mjs"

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

export function fileMode(file, fallback = "0644", keyBearing = false) {
  if (keyBearing) return "0600"
  const raw = String(file?.mode || "")
  return /^0[0-7]{3}$/.test(raw) ? raw : fallback
}

function claudeModelName(model) {
  const clean = String(model || "").replace(/\[1m\]$/i, "").toLowerCase().replaceAll(".", "-")
  const m = /claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:[^0-9]|$)/.exec(clean)
  if (!m) return ""
  return `claude-${m[1]}-${m[2]}${m[3] ? `-${m[3]}` : ""}`
}

export function mergeClaude(existing, genFiles, { settings = {}, prevSettings = {} } = {}) {
  const genSettings = genFiles.find((f) => f.path === ".claude/settings.json")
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
  const genEnv = gen.env && typeof gen.env === "object" && !Array.isArray(gen.env) ? gen.env : {}
  merged.env = { ...curEnv, ...genEnv }

  const s = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {}
  const prev = prevSettings && typeof prevSettings === "object" && !Array.isArray(prevSettings) ? prevSettings : {}

  const putEnv = (key, value) => {
    if (value === undefined || value === null || value === "") delete merged.env[key]
    else merged.env[key] = String(value)
  }
  const restoreEnv = (key) => {
    if (Object.hasOwn(genEnv, key)) merged.env[key] = genEnv[key]
    else delete merged.env[key]
  }

  // effort: low/medium/high/xhigh/max; max is the session-wide env switch,
  // other levels go into settings.json (and modelSettings for Claude models).
  if (Object.hasOwn(s, "effort")) {
    const v = String(s.effort || "")
    if (v === "max") {
      merged.env.CLAUDE_CODE_EFFORT_LEVEL = "max"
      delete merged.effortLevel
      const name = claudeModelName(merged.model)
      if (name && merged.modelSettings && merged.modelSettings[name]) {
        const next = { ...merged.modelSettings[name] }
        delete next.effortLevel
        const ms = { ...merged.modelSettings, [name]: next }
        if (Object.keys(next).length) merged.modelSettings = ms
        else {
          delete ms[name]
          if (Object.keys(ms).length) merged.modelSettings = ms
          else delete merged.modelSettings
        }
      }
    } else if (v) {
      if (merged.env.CLAUDE_CODE_EFFORT_LEVEL) delete merged.env.CLAUDE_CODE_EFFORT_LEVEL
      merged.effortLevel = v
      const name = claudeModelName(merged.model)
      if (name) {
        const base = cur.modelSettings && typeof cur.modelSettings === "object" ? cur.modelSettings : {}
        merged.modelSettings = { ...base, [name]: { ...(base[name] || {}), effortLevel: v } }
      }
    }
  } else if (Object.hasOwn(prev, "effort")) {
    if (merged.env.CLAUDE_CODE_EFFORT_LEVEL) delete merged.env.CLAUDE_CODE_EFFORT_LEVEL
    delete merged.effortLevel
    const name = claudeModelName(merged.model)
    if (name && merged.modelSettings && merged.modelSettings[name]) {
      const next = { ...merged.modelSettings[name] }
      delete next.effortLevel
      const ms = { ...merged.modelSettings, [name]: next }
      if (Object.keys(next).length) merged.modelSettings = ms
      else {
        delete ms[name]
        if (Object.keys(ms).length) merged.modelSettings = ms
        else delete merged.modelSettings
      }
    }
  }

  // ultracode: only written when on; turning it off removes the key we set.
  if (s.ultracode === true) merged.ultracode = true
  else if (Object.hasOwn(prev, "ultracode") && merged.ultracode === true) delete merged.ultracode

  // permission mode is the user's own Claude Code setting; defaults are not
  // written and ours is taken out when cleared or disconnected.
  if (s.permission_mode) {
    const base = cur.permissions && typeof cur.permissions === "object" && !Array.isArray(cur.permissions) ? cur.permissions : {}
    merged.permissions = { ...base, defaultMode: s.permission_mode }
    if (s.permission_mode === "bypassPermissions") merged.skipDangerousModePermissionPrompt = true
  } else if (Object.hasOwn(prev, "permission_mode")) {
    const base = cur.permissions && typeof cur.permissions === "object" && !Array.isArray(cur.permissions) ? cur.permissions : {}
    const next = { ...base }
    delete next.defaultMode
    if (Object.keys(next).length) merged.permissions = next
    else delete merged.permissions
  }

  // Claude Code tiers and subagent model: env variables that follow the
  // main model unless given one of their own.
  for (const [key, envKey] of [
    ["opus", "ANTHROPIC_DEFAULT_OPUS_MODEL"],
    ["sonnet", "ANTHROPIC_DEFAULT_SONNET_MODEL"],
    ["haiku", "ANTHROPIC_DEFAULT_HAIKU_MODEL"],
    ["fable", "ANTHROPIC_DEFAULT_FABLE_MODEL"],
    ["subagent", "CLAUDE_CODE_SUBAGENT_MODEL"],
  ]) {
    if (s[key]) {
      putEnv(envKey, s[key])
      if (key === "haiku") putEnv("ANTHROPIC_SMALL_FAST_MODEL", s[key])
    } else if (Object.hasOwn(prev, key)) {
      restoreEnv(envKey)
      if (key === "haiku") restoreEnv("ANTHROPIC_SMALL_FAST_MODEL")
    }
  }

  // auto mode classifier model and advisor model (as Magpie's own row).
  if (Object.hasOwn(s, "auto_mode")) {
    if (s.auto_mode) putEnv("CLAUDE_CODE_AUTO_MODE_MODEL", s.auto_mode)
    else restoreEnv("CLAUDE_CODE_AUTO_MODE_MODEL")
  } else if (Object.hasOwn(prev, "auto_mode")) {
    restoreEnv("CLAUDE_CODE_AUTO_MODE_MODEL")
  }
  if (Object.hasOwn(s, "advisor")) {
    if (s.advisor) {
      merged.advisorModel = s.advisor
      merged.env.CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL = "1"
    } else if (Object.hasOwn(prev, "advisor")) {
      delete merged.advisorModel
      restoreEnv("CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL")
    }
  } else if (Object.hasOwn(prev, "advisor")) {
    delete merged.advisorModel
    restoreEnv("CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL")
  }

  // The settings hold ANTHROPIC_AUTH_TOKEN; never write them world-readable.
  // ~/.claude.json is deliberately not touched: creating it for the onboarding
  // flag alone made disconnect delete Claude Code's sign-in, projects and MCP
  // servers, and Magpie can start Claude without it.
  return [
    {
      path: ".claude/settings.json",
      content: JSON.stringify(merged, null, 2) + "\n",
      mode: fileMode(genSettings, "0600", true),
    },
  ]
}

export function mergeCodex(existing, genFiles, { effort, settings = {}, prevSettings = {} } = {}) {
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
  const s = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {}
  const prev = prevSettings && typeof prevSettings === "object" && !Array.isArray(prevSettings) ? prevSettings : {}
  for (const def of CODEX_SETTINGS) {
    if (Object.hasOwn(s, def.key)) {
      const val = s[def.key]
      if (val === undefined || val === null || val === "" || val === "follow") {
        if (Object.hasOwn(prev, def.key)) {
          if (def.key.startsWith("default_subagent_")) text = delKeyInTable(text, "agents", def.key)
          else text = delTopLevelKey(text, def.key)
        }
        continue
      }
      const { table, key, raw } = codexSettingToml(def, val)
      if (table) text = setKeyInTable(text, `[${table}]`, table, key, raw)
      else text = setTopLevelKey(text, key, raw)
    } else if (Object.hasOwn(prev, def.key)) {
      // A setting the user cleared: take back the key this plugin wrote.
      if (def.key.startsWith("default_subagent_")) text = delKeyInTable(text, "agents", def.key)
      else text = delTopLevelKey(text, def.key)
    }
  }

  return [
    { path: ".codex/config.toml", content: text, mode: fileMode(genConfig, "0600", true) },
    { path: ".codex/magpie-models.json", content: genModels.content, mode: fileMode(genModels, "0644") },
  ]
}

export function mergeOpencode(existing, genFiles, { settings = {}, prevSettings = {} } = {}) {
  const genFile = genFiles.find((f) => f.path === ".config/opencode/opencode.json")
  if (!genFile) throw new Error("Magpie 没有返回 OpenCode 的配置文件")
  const genDoc = JSON.parse(genFile.content)
  const s = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {}
  const prev = prevSettings && typeof prevSettings === "object" && !Array.isArray(prevSettings) ? prevSettings : {}
  const protocolNpm = {
    "openai-completions": "@ai-sdk/openai-compatible",
    "openai-responses": "@ai-sdk/openai",
    "anthropic-messages": "@ai-sdk/anthropic",
  }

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
      const fresh = JSON.parse(JSON.stringify(genDoc))
      if (s.small_model) fresh.small_model = `magpie/${s.small_model}`
      if (s.protocol && protocolNpm[s.protocol]) {
        fresh.provider = fresh.provider && typeof fresh.provider === "object" ? fresh.provider : {}
        fresh.provider.magpie = { ...(fresh.provider.magpie || {}), npm: protocolNpm[s.protocol] }
      }
      // A fresh OpenCode config carries the Magpie provider's API key.
      out.push({ path, content: JSON.stringify(fresh, null, 2) + "\n", mode: fileMode(genFile, "0600", true) })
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
    const magpie = { ...(genDoc.provider?.magpie || {}) }
    if (s.protocol && protocolNpm[s.protocol]) magpie.npm = protocolNpm[s.protocol]
    const merged = { ...cur, model: genDoc.model, provider: { ...curProviders, magpie } }
    if (s.small_model) merged.small_model = `magpie/${s.small_model}`
    else if (Object.hasOwn(prev, "small_model") && merged.small_model === `magpie/${prev.small_model}`) {
      delete merged.small_model
    }
    out.push({ path, content: JSON.stringify(merged, null, 2) + "\n", mode: fileMode(genFile, "0600", true) })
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

export function mergeGrok(existing, { modelId, modelInfo, models, gatewayUrl, gatewayKey, effort, settings = {}, prevSettings = {} }) {
  let text = existingText(existing, ".grok/config.toml") ?? ""
  const s = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {}
  const prev = prevSettings && typeof prevSettings === "object" && !Array.isArray(prevSettings) ? prevSettings : {}
  const chosenEffort = String(s.effort || effort || "")

  // Magpie writes every Magpie model as its own [model."magpie/<id>"] table
  // so Grok's own picker lists them all; user tables stay untouched.
  const list = []
  const seen = new Set()
  const add = (m, fallbackId) => {
    const id = m?.id || fallbackId
    if (!m || !id || seen.has(id)) return
    seen.add(id)
    list.push(m.id ? m : { ...m, id })
  }
  if (Array.isArray(models)) for (const m of models) add(m)
  add(modelInfo, modelId)
  text = delTablesWithPrefix(text, "model.magpie/")
  for (const m of list) {
    const body = grokModelBlock({ modelId: m.id, modelInfo: m, gatewayUrl, gatewayKey })
    // Quote the model id as a TOML key; a raw id can contain quotes, ] or a
    // newline and inject unrelated keys.
    text = setTable(text, `[model.${JSON.stringify(`magpie/${m.id}`)}]`, body)
  }

  text = setKeyInTable(text, "[models]", "models", "default", JSON.stringify(`magpie/${modelId}`))
  if (chosenEffort) {
    text = setKeyInTable(text, "[models]", "models", "default_reasoning_effort", JSON.stringify(chosenEffort))
  } else if (Object.hasOwn(prev, "effort")) {
    text = delKeyInTable(text, "models", "default_reasoning_effort")
  }
  // Keep Grok's own default model (not a campaign default) while routed
  // through Magpie, as Magpie's own adapter does.
  text = setKeyInTable(text, "[features]", "features", "campaigns", "false")
  // Session titles follow the routed model unless the user set their own.
  const modelsTable = tableEntries(text, "models")
  const curSummary = String(modelsTable.session_summary || "")
  if (!curSummary || curSummary.startsWith("magpie/")) {
    text = setKeyInTable(text, "[models]", "models", "session_summary", JSON.stringify(`magpie/${modelId}`))
  }
  return [{ path: ".grok/config.toml", content: text, mode: "0600" }]
}

// Which existing files an agent's connect needs to read before merging.
export function readPathsForAgent(agentId) {
  switch (agentId) {
    case "claude":
      return [".claude/settings.json"]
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
