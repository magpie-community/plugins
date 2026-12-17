// High-level operations: probe a server, connect an agent to this Magpie,
// restore it. Works on a transport (real SSH in the service, local sh in tests).

import { AGENTS, agentDefinition, fileMode, mergeClaude, mergeCodex, mergeGrok, mergeOpencode, parseManifest, readPathsForAgent, summarizeAgent } from "./agents.mjs"
import { sameOrigin } from "./gateway.mjs"
import { probeRemote, readRemote, RemoteError, writeRemote, applyRemoteChanges } from "./remote.mjs"
import { unmergeContent } from "./unmerge.mjs"
import { filterGeneratedFiles } from "./agent-models.mjs"

const MANIFEST_REL = ".magpie-ssh-agents/state.json"

export function summarizeProbe(raw, cfg = {}) {
  const manifest = parseManifest(raw.stateText)
  const managedEnv = raw.exists || {}
  const gatewayUrls = [
    ...(cfg.server?.gatewayUrl ? [cfg.server.gatewayUrl] : []),
    ...(cfg.candidateUrls || []),
  ].filter(Boolean)
  // A probe reaches the gateway without a key. Any HTTP answer (401 included)
  // means the address is a gateway; only no answer ("000") is unreachable.
  const answered = (raw.gateway || []).filter((g) => g.code && g.code !== "000")
  const reachable = [...new Set(answered.map((g) => g.url))]
  const identified = answered.find((g) => g.magpie !== false)
  const gateway = {
    candidates: raw.gateway || [],
    reachable,
    preferred:
      cfg.server?.gatewayUrl && reachable.includes(cfg.server.gatewayUrl)
        ? cfg.server.gatewayUrl
        : identified?.url || reachable[0] || "",
  }
  const agents = AGENTS.map((def) => {
    const bin = raw.bins?.[def.id] || ""
    const detected = !!(bin || def.detect(managedEnv))
    const summary = summarizeAgent(def.id, raw.files || {})
    const managed = manifest.agents[def.id] || null
    const linked = !!(summary.baseUrl && gatewayUrls.some((u) => sameOrigin(u, summary.baseUrl)))
    let configPath = def.configPath
    if (def.id === "opencode") {
      if (managedEnv?.[".config/opencode/opencode.jsonc"]) configPath = "~/.config/opencode/opencode.jsonc"
      else if (managedEnv?.[".config/opencode/opencode.json"]) configPath = "~/.config/opencode/opencode.json"
    }
    return {
      id: def.id,
      name: def.name,
      detected,
      bin,
      configPath,
      effortSupported: !!def.effort,
      freshOnly: !!def.freshOnly,
      connection: summary,
      linked,
      managedByPlugin: !!managed,
      managed: managed
        ? {
            model: managed.model || "",
            effort: managed.effort || "",
            gateway: managed.gateway || "",
            connectedAt: managed.connectedAt || "",
            updatedAt: managed.updatedAt || "",
          }
        : null,
    }
  })
  return {
    ok: true,
    probedAt: new Date().toISOString(),
    remote: raw.remote,
    exists: raw.exists || {},
    gateway,
    agents,
  }
}

export async function probeServer(transport, cfg) {
  const raw = await probeRemote(transport, {
    candidateUrls: cfg.candidateUrls,
    timeoutMs: cfg.timeoutMs,
  })
  return summarizeProbe(raw, cfg)
}

async function probeAfter(transport, cfg, extra = {}) {
  try {
    const probe = await probeServer(transport, cfg)
    return { ...extra, probe }
  } catch (e) {
    return { ...extra, probe: null, probeError: e?.message || String(e) }
  }
}

function friendlyGatewayError(candidates) {
  const tried = candidates.map((c) => `${c.url} → ${describeCode(c.code)}`).join("；")
  return new RemoteError(
    `SSH 服务器无法访问本机 Magpie 网关（${tried || "没有候选地址"}）。` +
      "请确认 Magpie 开启了局域网共享、防火墙允许 3425 端口，且服务器 IP 在允许列表中；" +
      "也可以在服务器设置里手动填写服务器能访问到的网关地址。"
  )
}

function describeCode(code) {
  if (code === "200") return "200"
  if (code === "401" || code === "403") return `${code}（网关已响应，未带密钥）`
  if (!code || code === "000") return "无法连接"
  return code
}

function explicitGatewayUrls(cfg) {
  const out = []
  const add = (u) => {
    const s = String(u || "").trim().replace(/\/+$/, "")
    if (s && !out.includes(s)) out.push(s)
  }
  add(cfg.server?.gatewayUrl)
  add(cfg.gatewayUrl)
  for (const u of cfg.explicitGatewayUrls || []) add(u)
  return out
}

function pickGatewayUrl(checked, preferredFromServer, cfg = {}) {
  const explicit = new Set(explicitGatewayUrls(cfg))
  // A key may only be written for an address the user typed (server or
  // plugin option) or one that identified itself as Magpie without a key.
  const ok = checked.filter(
    (g) => g.code && g.code !== "000" && (explicit.has(String(g.url || "").replace(/\/+$/, "")) || g.magpie !== false)
  )
  if (preferredFromServer) {
    const m = ok.find((g) => g.url === preferredFromServer)
    if (m) return m.url
  }
  return ok.length ? ok[0].url : ""
}

export async function connectAgent(transport, cfg, { agentId, modelId, effort = "", settings = null }) {
  const def = agentDefinition(agentId)
  if (!def) throw new RemoteError(`不支持的 agent：${agentId}`)
  if (!modelId) throw new RemoteError("请选择一个模型")
  const remoteKey = cfg.remoteKey || cfg.gatewayKey
  if (!cfg.gatewayKey && !remoteKey) {
    throw new RemoteError(
      "本机 Magpie 没有配置网关密钥：请在插件选项中设置 gatewayKey（建议使用 Magpie 中为该插件创建、可单独撤销的具名网关密钥）"
    )
  }
  if (effort && !def.effort) throw new RemoteError(`${def.name} 不支持设置推理强度`)
  if (effort) {
    const levels = cfg.modelInfo?.reasoningLevels || []
    if (levels.length && !levels.includes(effort)) throw new RemoteError(`模型 ${modelId} 不支持推理强度 ${effort}`)
  }

  const readPaths = readPathsForAgent(agentId)
  const remote = await readRemote(transport, readPaths, {
    candidateUrls: cfg.candidateUrls,
  })

  const checked = (remote.gateway || []).filter((g) => g.url)
  const gatewayUrl = pickGatewayUrl(checked, cfg.server?.gatewayUrl || cfg.preferredGatewayUrl || "", cfg)
  const hasCurl = cfg.hasCurl !== false
  if (!gatewayUrl) {
    const explicit = explicitGatewayUrls(cfg)
    if (!hasCurl && explicit.length) {
      // Without curl we cannot verify; only an address the user typed may be
      // used, never an unconfirmed autodetected LAN candidate.
      cfg = { ...cfg, gatewayUrlFallback: explicit[0] }
    } else {
      throw friendlyGatewayError(checked)
    }
  }
  let finalGatewayUrl = gatewayUrl || cfg.gatewayUrlFallback
  finalGatewayUrl = finalGatewayUrl.replace(/\/+$/, "")

  const existing = remote.entries
  const prevManifest = parseManifest(remote.stateText)
  const prevEntry = prevManifest.agents[agentId] || null
  const prevSettings =
    prevEntry?.settings && typeof prevEntry.settings === "object" && !Array.isArray(prevEntry.settings) ? prevEntry.settings : {}
  const agentSettings = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {}

  let genFiles = []
  if (agentId !== "grok") {
    genFiles = await cfg.requestAgentConfig({
      agent: agentId,
      gateway: finalGatewayUrl,
      key: remoteKey,
      model: modelId,
      authKey: cfg.gatewayKey || remoteKey,
      models: Array.isArray(cfg.allowedModels) ? cfg.allowedModels : undefined,
    })
    if (Array.isArray(genFiles?.files) && Array.isArray(cfg.allowedModels)) {
      genFiles = { ...genFiles, files: filterGeneratedFiles(genFiles.files, cfg.allowedModels) }
    }
  }

  let files
  if (agentId === "claude") {
    files = mergeClaude(existing, genFiles.files, { settings: agentSettings, prevSettings })
  } else if (agentId === "codex") {
    files = mergeCodex(existing, genFiles.files, { effort, settings: agentSettings, prevSettings })
  } else if (agentId === "opencode") {
    files = mergeOpencode(existing, genFiles.files, { settings: agentSettings, prevSettings })
  } else if (agentId === "grok") {
    files = mergeGrok(existing, {
      modelId,
      modelInfo: cfg.modelInfo,
      models: Array.isArray(cfg.catalogModels) ? cfg.catalogModels : null,
      gatewayUrl: finalGatewayUrl,
      gatewayKey: remoteKey,
      effort,
      settings: agentSettings,
      prevSettings,
    })
  } else if (agentId === "dsh") {
    const hasSettings = existing[".dsh/settings.yaml"]?.exists
    const hasPatch = existing[".dsh/profiles/web/cordis.patch.yml"]?.exists
    if (hasSettings || hasPatch) {
      throw new RemoteError(
        "服务器上已有 DeepSeek Harness 配置（~/.dsh），为避免覆盖你的 profile，本插件暂不支持合并 DSH 配置。请先在服务器上手动配置 DSH，或移除 ~/.dsh 后再试。"
      )
    }
    files = genFiles.files.map((f) => ({
      path: f.path,
      content: f.content,
      mode: fileMode(f, "0644", f.path.endsWith(".credentials.yaml") || f.path.endsWith(".env")),
    }))
  } else {
    throw new RemoteError(`尚未实现 ${def.name} 的配置写入`)
  }

  const backupDir = prevEntry?.backupDir || `${agentId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const knownFiles = new Map((prevEntry?.files || []).map((f) => [f.path, f]))
  const backups = []
  const fileRecords = []
  for (const f of files) {
    const prior = knownFiles.get(f.path)
    if (prior) {
      // A later connect/model change rewrites this file: remember exactly
      // what we wrote now so disconnect can undo only that.
      fileRecords.push({ ...prior, mode: fileMode(f, prior.mode || "0644"), written: f.content })
      continue
    }
    const ex = existing[f.path]
    const existed = !!ex?.exists
    const backupPath = `.magpie-ssh-agents/backups/${backupDir}/${f.path}`
    if (existed) backups.push({ path: f.path, backupPath })
    fileRecords.push({
      path: f.path,
      existed,
      backup: backupPath,
      mode: fileMode(f, "0644"),
      written: f.content,
    })
  }
  // Keep records for files managed earlier even if this write did not touch them.
  for (const [p, rec] of knownFiles) {
    if (!fileRecords.some((r) => r.path === p)) fileRecords.push(rec)
  }

  const now = new Date().toISOString()
  const nextManifest = {
    version: 1,
    agents: {
      ...prevManifest.agents,
      [agentId]: {
        agent: agentId,
        model: modelId,
        effort: effort || "",
        settings: agentSettings,
        gateway: finalGatewayUrl,
        connectedAt: prevEntry?.connectedAt || now,
        updatedAt: now,
        backupDir,
        files: fileRecords,
      },
    },
  }
  const manifestText = JSON.stringify(nextManifest, null, 2) + "\n"

  await writeRemote(transport, { backups, files, manifestText })
  const result = {
    ok: true,
    connected: true,
    agent: agentId,
    model: modelId,
    effort: effort || "",
    gatewayUrl: finalGatewayUrl,
    files: files.map((f) => f.path),
    gatewayUnverified: !gatewayUrl,
  }
  // The automatic expose sync skips the post-write probe (one less SSH
  // connection per operation); the legacy /api/connect keeps it for callers
  // that read the refreshed probe from its response.
  if (cfg.probeAfter === false) return result
  return probeAfter(transport, cfg, result)
}

function manifestRel(p) {
  const s = String(p || "")
  if (!s || s.startsWith("/") || s.split("/").includes("..") || !/^[A-Za-z0-9._/-]+$/.test(s)) {
    throw new RemoteError(`不安全的远端路径：${p}`)
  }
  return s
}

// If the restored/kept Codex config still points model_catalog_json at
// magpie-models.json, that file cannot be removed with the plugin: Codex
// would fail to open with a config naming a missing catalog.
export function keepReferencedModelCatalog(finalContents, deletes) {
  const cfg =
    finalContents && typeof finalContents.get === "function"
      ? finalContents.get(".codex/config.toml")
      : finalContents?.[".codex/config.toml"]
  if (typeof cfg === "string" && /model_catalog_json\s*=\s*["'][^"']*magpie-models\.json["']/.test(cfg)) {
    const i = deletes.indexOf(".codex/magpie-models.json")
    if (i >= 0) deletes.splice(i, 1)
  }
  return deletes
}

export async function disconnectAgent(transport, cfg, { agentId }) {
  const def = agentDefinition(agentId)
  if (!def) throw new RemoteError(`不支持的 agent：${agentId}`)
  const first = await readRemote(transport, [], { candidateUrls: [] })
  const manifest = parseManifest(first.stateText)
  const entry = manifest.agents[agentId]
  if (!entry) throw new RemoteError(`${def.name} 目前不由本插件管理（没有可恢复的备份）`)

  const records = (Array.isArray(entry.files) ? entry.files : []).filter((r) => r && typeof r.path === "string")
  const paths = []
  for (const rec of records) {
    manifestRel(rec.path)
    paths.push(rec.path)
    if (rec.existed) {
      if (!rec.backup) throw new RemoteError(`~/${rec.path} 的备份记录缺失，已保留本插件的恢复记录；请手动检查服务器配置`)
      manifestRel(rec.backup)
      paths.push(rec.backup)
    }
    if (typeof rec.written !== "string") {
      throw new RemoteError(`~/${rec.path} 缺少写入记录，无法安全移除插件写入的配置；已保留恢复记录，请手动处理`)
    }
  }
  const remote = await readRemote(transport, paths, { candidateUrls: [] })

  const writes = []
  const deletes = []
  for (const rec of records) {
    const current = remote.entries[rec.path]
    if (!current?.exists) continue // the user already removed it; nothing to restore
    if (typeof current.content !== "string") {
      throw new RemoteError(`~/${rec.path} 无法读取（文件过大或不可读），已保留本插件的恢复记录`)
    }
    let original = null
    if (rec.existed) {
      const backup = remote.entries[rec.backup]
      if (!backup?.exists || typeof backup.content !== "string") {
        throw new RemoteError(
          `~/${rec.path} 的备份（${rec.backup}）缺失，无法还原；已保留本插件的恢复记录，请手动检查服务器配置`
        )
      }
      original = backup.content
    }
    const merged = unmergeContent({ current: current.content, written: rec.written, original })
    if (merged.deleted) deletes.push(rec.path)
    else if (merged.content === null) continue
    else if (merged.content !== current.content) {
      writes.push({ path: rec.path, content: merged.content, mode: rec.mode || "0600" })
    } else if (current.content !== rec.written) {
      // The user changed every line/value we would have removed; silently
      // dropping the record would leave the gateway key behind.
      throw new RemoteError(
        `~/${rec.path} 连接后被修改，无法安全移除插件写入的配置；已保留本插件的恢复记录，请手动检查`
      )
    }
  }

  const finalContents = new Map()
  for (const rec of records) {
    if (deletes.includes(rec.path)) continue
    const w = writes.find((x) => x.path === rec.path)
    if (w) finalContents.set(rec.path, w.content)
    else {
      const cur = remote.entries[rec.path]
      if (cur?.exists && typeof cur.content === "string") finalContents.set(rec.path, cur.content)
    }
  }
  keepReferencedModelCatalog(finalContents, deletes)

  const nextAgents = { ...manifest.agents }
  delete nextAgents[agentId]
  const manifestText = JSON.stringify({ version: 1, agents: nextAgents }, null, 2) + "\n"
  await applyRemoteChanges(transport, {
    writes,
    deletes,
    manifestText,
    backupDir: entry.backupDir || "",
  })
  if (cfg.probeAfter === false) return { ok: true, disconnected: true, agent: agentId }
  return probeAfter(transport, cfg, { ok: true, disconnected: true, agent: agentId })
}
