// Bun runtime sync engine for DeepSeek Harness Uncensored (~/.dsh-uncensored).
// Watches ~/.dsh-uncensored/magpie-state.json (written by magpie via
// dsh-uncensored.agent.js) and atomically syncs providers, default model, and
// MAGPIE_GATEWAY_KEY into:
//   - ~/.dsh-uncensored/profiles/desktop/cordis.patch.yml
//   - ~/.dsh-uncensored/.env
//   - ~/.dsh-uncensored/.credentials.yaml

import fs from "node:fs"
import path from "node:path"
import os from "node:os"

const PATCH_HEADER =
  "# Your patch layer for this dsh profile, applied after every bundle layer:\n" +
  "# a top-level YAML array of loader patch entries (id-targeted config\n" +
  "# overrides, disables, and insert lists; `!!js` expressions allowed).\n"

export function pathsFor(dshuDir = path.join(os.homedir(), ".dsh-uncensored")) {
  return {
    dshuDir,
    stateFile: path.join(dshuDir, "magpie-state.json"),
    backupFile: path.join(dshuDir, "magpie-backup.json"),
    patchFile: path.join(dshuDir, "profiles", "desktop", "cordis.patch.yml"),
    envFile: path.join(dshuDir, ".env"),
    credFile: path.join(dshuDir, ".credentials.yaml"),
  }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null
    const raw = fs.readFileSync(filePath, "utf8")
    if (!raw.trim()) return null
    return JSON.parse(raw)
  } catch (err) {
    console.error(`[dsh-uncensored] Failed to parse JSON ${filePath}:`, err)
    return null
  }
}

function writeTextAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.magpie-tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  try {
    fs.writeFileSync(tmp, content, "utf8")
    try {
      fs.renameSync(tmp, filePath)
    } catch (err) {
      if (err && (err.code === "EPERM" || err.code === "EBUSY" || err.code === "EACCES")) {
        fs.writeFileSync(filePath, content, "utf8")
      } else {
        throw err
      }
    }
  } finally {
    if (fs.existsSync(tmp)) {
      try {
        fs.unlinkSync(tmp)
      } catch {}
    }
  }
}

export function isAnthropicModel(m) {
  if (!m || typeof m !== "object") return false
  const id = String(m.id || "").toLowerCase()
  const eps = Array.isArray(m.native_endpoints) ? m.native_endpoints : []
  const hasMessages = eps.some((e) => typeof e === "string" && e.includes("/v1/messages"))
  const hasChat = eps.some((e) => typeof e === "string" && e.includes("/v1/chat/completions"))
  if (id.includes("claude")) return true
  if (hasMessages && !hasChat) return true
  return false
}

export function buildReasoningEfforts(efforts) {
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined
  const map = {}
  for (const e of efforts) {
    if (e === "none" || e === "off") {
      map.off = "none"
    } else if (typeof e === "string" && e.length > 0) {
      map[e] = e
    }
  }
  return Object.keys(map).length > 0 ? map : undefined
}

export function toDshModelEntry(m, anthropic) {
  const entry = {
    id: m.id,
    name: m.name || m.id,
  }
  if (typeof m.context === "number" && m.context > 0) {
    entry.contextWindow = m.context
  }
  entry.input = m.images ? ["text", "image"] : ["text"]
  const efforts = buildReasoningEfforts(m.efforts)
  if (efforts) {
    entry.reasoningEfforts = efforts
  }
  if (anthropic) {
    entry.compat = { forceAdaptiveThinking: true }
  }
  return entry
}

function syncEnvFile(envFile, gatewayKey) {
  let lines = []
  if (fs.existsSync(envFile)) {
    lines = fs.readFileSync(envFile, "utf8").split(/\r?\n/)
  }
  const filtered = lines.filter((line) => !/^\s*MAGPIE_GATEWAY_KEY\s*=/.test(line))
  while (filtered.length > 0 && filtered[filtered.length - 1] === "") {
    filtered.pop()
  }
  if (gatewayKey) {
    filtered.push(`MAGPIE_GATEWAY_KEY=${gatewayKey}`)
    const out = filtered.join("\n") + "\n"
    if (!fs.existsSync(envFile) || fs.readFileSync(envFile, "utf8") !== out) {
      writeTextAtomic(envFile, out)
    }
  } else if (fs.existsSync(envFile)) {
    const hadKey = lines.some((line) => /^\s*MAGPIE_GATEWAY_KEY\s*=/.test(line))
    if (!hadKey) return
    if (filtered.length === 0) {
      fs.unlinkSync(envFile)
    } else {
      const out = filtered.join("\n") + "\n"
      if (fs.readFileSync(envFile, "utf8") !== out) {
        writeTextAtomic(envFile, out)
      }
    }
  }
}

function syncCredentialsFile(credFile, gatewayKey) {
  if (!fs.existsSync(credFile)) {
    if (!gatewayKey) return
    const doc = {
      version: 1,
      records: {},
      refs: { MAGPIE_GATEWAY_KEY: gatewayKey },
    }
    writeTextAtomic(credFile, Bun.YAML.stringify(doc, null, 2).trimEnd() + "\n")
    return
  }

  let doc
  try {
    doc = Bun.YAML.parse(fs.readFileSync(credFile, "utf8"))
  } catch (err) {
    console.error("[dsh-uncensored] Failed to parse .credentials.yaml:", err)
    return
  }
  if (!doc || typeof doc !== "object") return

  if (gatewayKey) {
    if (!doc.refs || typeof doc.refs !== "object") doc.refs = {}
    if (doc.refs.MAGPIE_GATEWAY_KEY === gatewayKey) return
    doc.refs.MAGPIE_GATEWAY_KEY = gatewayKey
  } else {
    if (!doc.refs || !("MAGPIE_GATEWAY_KEY" in doc.refs)) return
    delete doc.refs.MAGPIE_GATEWAY_KEY
  }

  const out = Bun.YAML.stringify(doc, null, 2).trimEnd() + "\n"
  writeTextAtomic(credFile, out)
}

function loadPatchEntries(patchFile) {
  if (!fs.existsSync(patchFile)) return []
  const raw = fs.readFileSync(patchFile, "utf8")
  const parsed = Bun.YAML.parse(raw)
  return Array.isArray(parsed) ? parsed : []
}

function savePatchEntries(patchFile, entries) {
  const body = Bun.YAML.stringify(entries, null, 2).trimEnd() + "\n"
  const out = PATCH_HEADER + body
  if (fs.existsSync(patchFile) && fs.readFileSync(patchFile, "utf8") === out) {
    return
  }
  writeTextAtomic(patchFile, out)
}

export function applyConnected(state, paths) {
  const gatewayKey = state.gatewayKey
  const gatewayUrl = (state.gatewayUrl || "http://127.0.0.1:3425").replace(/\/+$/, "")
  const gatewayV1 = state.gatewayV1 || `${gatewayUrl}/v1`
  const selectedId =
    typeof state.model === "string" && state.model.length > 0
      ? state.model
      : state.selectedModel?.id || null

  const allModels = Array.isArray(state.models) ? state.models.slice() : []
  if (
    state.selectedModel &&
    state.selectedModel.id &&
    !allModels.some((m) => m && m.id === state.selectedModel.id)
  ) {
    allModels.unshift(state.selectedModel)
  }

  const openaiModels = []
  const anthropicModels = []
  for (const m of allModels) {
    if (!m || !m.id) continue
    if (isAnthropicModel(m)) {
      anthropicModels.push(toDshModelEntry(m, true))
    } else {
      openaiModels.push(toDshModelEntry(m, false))
    }
  }

  if (
    selectedId &&
    !openaiModels.some((m) => m.id === selectedId) &&
    !anthropicModels.some((m) => m.id === selectedId)
  ) {
    openaiModels.unshift({
      id: selectedId,
      name: selectedId,
      input: ["text", "image"],
    })
  }

  syncEnvFile(paths.envFile, gatewayKey)
  syncCredentialsFile(paths.credFile, gatewayKey)

  const entries = loadPatchEntries(paths.patchFile)

  let defaultEntry = entries.find((e) => e && e.id === "agent-default-model")
  if (
    defaultEntry &&
    defaultEntry.config &&
    defaultEntry.config.provider !== "magpie" &&
    defaultEntry.config.provider !== "magpie-anthropic"
  ) {
    writeTextAtomic(
      paths.backupFile,
      JSON.stringify(
        {
          provider: defaultEntry.config.provider,
          model: defaultEntry.config.model,
        },
        null,
        2
      ) + "\n"
    )
  }

  let llmEntry = entries.find((e) => e && e.id === "llm-pi-ai")
  if (!llmEntry) {
    llmEntry = {
      id: "llm-pi-ai",
      name: "@deepseek-ai/dsh-llm-pi-ai",
      config: { providers: {} },
    }
    entries.push(llmEntry)
  }
  if (!llmEntry.config || typeof llmEntry.config !== "object") {
    llmEntry.config = {}
  }
  if (!llmEntry.config.providers || typeof llmEntry.config.providers !== "object") {
    llmEntry.config.providers = {}
  }

  if (openaiModels.length > 0) {
    llmEntry.config.providers.magpie = {
      displayName: "Magpie",
      apiKeyEnv: "MAGPIE_GATEWAY_KEY",
      api: "openai-completions",
      baseURL: gatewayV1,
      models: openaiModels,
      streamIdleTimeoutMs: 600000,
      defaultMaxTokens: 32768,
    }
  } else {
    delete llmEntry.config.providers.magpie
  }

  if (anthropicModels.length > 0) {
    llmEntry.config.providers["magpie-anthropic"] = {
      displayName: "Magpie · Anthropic",
      apiKeyEnv: "MAGPIE_GATEWAY_KEY",
      api: "anthropic-messages",
      baseURL: gatewayUrl,
      models: anthropicModels,
      streamIdleTimeoutMs: 600000,
      defaultMaxTokens: 32768,
    }
  } else {
    delete llmEntry.config.providers["magpie-anthropic"]
  }

  if (selectedId) {
    const selectedProvider = anthropicModels.some((m) => m.id === selectedId)
      ? "magpie-anthropic"
      : "magpie"
    if (!defaultEntry) {
      defaultEntry = {
        id: "agent-default-model",
        name: "@deepseek-ai/dsh-agent-default-model",
        config: {
          provider: selectedProvider,
          model: selectedId,
        },
      }
      entries.unshift(defaultEntry)
    } else {
      if (!defaultEntry.config || typeof defaultEntry.config !== "object") {
        defaultEntry.config = {}
      }
      defaultEntry.config.provider = selectedProvider
      defaultEntry.config.model = selectedId
    }
  }

  savePatchEntries(paths.patchFile, entries)
}

export function applyDisconnected(paths) {
  syncEnvFile(paths.envFile, null)
  syncCredentialsFile(paths.credFile, null)

  if (!fs.existsSync(paths.patchFile)) return
  const entries = loadPatchEntries(paths.patchFile)
  let changed = false

  const llmEntry = entries.find((e) => e && e.id === "llm-pi-ai")
  if (llmEntry && llmEntry.config && llmEntry.config.providers) {
    if ("magpie" in llmEntry.config.providers) {
      delete llmEntry.config.providers.magpie
      changed = true
    }
    if ("magpie-anthropic" in llmEntry.config.providers) {
      delete llmEntry.config.providers["magpie-anthropic"]
      changed = true
    }
  }

  const defaultEntry = entries.find((e) => e && e.id === "agent-default-model")
  if (
    defaultEntry &&
    defaultEntry.config &&
    (defaultEntry.config.provider === "magpie" ||
      defaultEntry.config.provider === "magpie-anthropic")
  ) {
    const backup = readJsonSafe(paths.backupFile)
    if (backup && backup.provider && backup.model) {
      defaultEntry.config.provider = backup.provider
      defaultEntry.config.model = backup.model
    } else {
      const remaining = llmEntry?.config?.providers || {}
      const firstProvider = Object.keys(remaining)[0]
      const firstModel = remaining[firstProvider]?.models?.[0]?.id
      if (firstProvider && firstModel) {
        defaultEntry.config.provider = firstProvider
        defaultEntry.config.model = firstModel
      }
    }
    changed = true
  }

  if (changed) {
    savePatchEntries(paths.patchFile, entries)
  }
}

export function sync(paths, tracker = null) {
  if (!fs.existsSync(paths.dshuDir)) return false
  let raw = ""
  if (fs.existsSync(paths.stateFile)) {
    raw = fs.readFileSync(paths.stateFile, "utf8")
  }
  if (tracker && raw === tracker.lastSig) return false
  if (tracker) tracker.lastSig = raw

  const state = raw.trim() ? JSON.parse(raw) : null
  if (
    state &&
    state.connected &&
    typeof state.gatewayKey === "string" &&
    state.gatewayKey.length > 0
  ) {
    applyConnected(state, paths)
  } else {
    applyDisconnected(paths)
  }
  return true
}

export function startBridge(paths, pollMs = 2000) {
  const tracker = { lastSig: null }
  let debounceTimer = null
  let watcher = null

  const runSync = () => {
    try {
      sync(paths, tracker)
    } catch (err) {
      console.error("[dsh-uncensored] Sync error:", err)
    }
  }

  const scheduleSync = () => {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(runSync, 120)
  }

  runSync()

  if (fs.existsSync(paths.dshuDir)) {
    try {
      watcher = fs.watch(paths.dshuDir, (_eventType, filename) => {
        if (!filename || filename === "magpie-state.json") {
          scheduleSync()
        }
      })
    } catch (err) {
      console.error("[dsh-uncensored] fs.watch failed, relying on polling:", err)
    }
  }

  const timer = setInterval(runSync, pollMs)

  return function stop() {
    if (debounceTimer) clearTimeout(debounceTimer)
    clearInterval(timer)
    if (watcher) {
      try {
        watcher.close()
      } catch {}
    }
  }
}
