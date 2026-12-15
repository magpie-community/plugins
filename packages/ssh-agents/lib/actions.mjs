// High-level operations: probe a server, connect an agent to this Magpie,
// restore it. Works on a transport (real SSH in the service, local sh in tests).

import { AGENTS, agentDefinition, mergeClaude, mergeCodex, mergeGrok, mergeOpencode, parseManifest, readPathsForAgent, summarizeAgent } from "./agents.mjs"
import { sameOrigin } from "./gateway.mjs"
import { probeRemote, readRemote, restoreRemote, RemoteError, writeRemote } from "./remote.mjs"

const MANIFEST_REL = ".magpie-ssh-agents/state.json"

export function summarizeProbe(raw, cfg = {}) {
  const manifest = parseManifest(raw.stateText)
  const managedEnv = raw.exists || {}
  const gatewayUrls = [
    ...(cfg.server?.gatewayUrl ? [cfg.server.gatewayUrl] : []),
    ...(cfg.candidateUrls || []),
  ].filter(Boolean)
  const reachable = (raw.gateway || []).filter((g) => g.code === "200").map((g) => g.url)
  const gateway = {
    candidates: raw.gateway || [],
    reachable,
    preferred: cfg.server?.gatewayUrl && reachable.includes(cfg.server.gatewayUrl) ? cfg.server.gatewayUrl : reachable[0] || "",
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
    gatewayKey: cfg.gatewayKey,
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

function friendlyGatewayError(candidates, keyPresent) {
  const tried = candidates.map((c) => `${c.url} → ${describeCode(c.code)}`).join("；")
  if (!keyPresent) {
    return new RemoteError("本机 Magpie 没有可用的网关密钥：请开启局域网共享（设置 → 网关），或在插件选项中设置 gatewayKey")
  }
  const rejected = candidates.some((c) => c.code === "401" || c.code === "403")
  if (rejected) {
    return new RemoteError(`服务器可以访问网关，但网关拒绝了密钥（401/403）。请确认网关密钥有效：${tried}`)
  }
  return new RemoteError(
    `SSH 服务器无法访问本机 Magpie 网关（${tried || "没有候选地址"}）。` +
      "请确认 Magpie 开启了局域网共享、防火墙允许 3425 端口，且服务器 IP 在允许列表中；" +
      "也可以在服务器设置里手动填写服务器能访问到的网关地址。"
  )
}

function describeCode(code) {
  if (code === "200") return "200"
  if (code === "401" || code === "403") return `${code}（密钥被拒绝）`
  if (!code || code === "000") return "无法连接"
  return code
}

function pickGatewayUrl(checked, preferredFromServer) {
  const ok = checked.filter((g) => g.code === "200")
  if (preferredFromServer) {
    const m = checked.find((g) => g.url === preferredFromServer && g.code === "200")
    if (m) return m.url
  }
  return ok.length ? ok[0].url : ""
}

export async function connectAgent(transport, cfg, { agentId, modelId, effort = "" }) {
  const def = agentDefinition(agentId)
  if (!def) throw new RemoteError(`不支持的 agent：${agentId}`)
  if (!modelId) throw new RemoteError("请选择一个模型")
  const remoteKey = cfg.remoteKey || cfg.gatewayKey
  if (!cfg.gatewayKey && !remoteKey) {
    throw new RemoteError("本机 Magpie 没有可用的网关密钥：请开启局域网共享或在插件选项中设置 gatewayKey")
  }
  if (effort && !def.effort) throw new RemoteError(`${def.name} 不支持设置推理强度`)
  if (effort) {
    const levels = cfg.modelInfo?.reasoningLevels || []
    if (levels.length && !levels.includes(effort)) throw new RemoteError(`模型 ${modelId} 不支持推理强度 ${effort}`)
  }

  const readPaths = readPathsForAgent(agentId)
  const remote = await readRemote(transport, readPaths, {
    candidateUrls: cfg.candidateUrls,
    gatewayKey: remoteKey,
  })

  const checked = (remote.gateway || []).filter((g) => g.url)
  const gatewayUrl = pickGatewayUrl(checked, cfg.server?.gatewayUrl || cfg.preferredGatewayUrl || "")
  const hasCurl = cfg.hasCurl !== false
  if (!gatewayUrl) {
    if (!hasCurl && (cfg.server?.gatewayUrl || cfg.candidateUrls?.[0])) {
      // Without curl we cannot verify; use the best configured address.
      cfg = { ...cfg, gatewayUrlFallback: cfg.server?.gatewayUrl || cfg.candidateUrls[0] }
    } else {
      throw friendlyGatewayError(checked, true)
    }
  }
  let finalGatewayUrl = gatewayUrl || cfg.gatewayUrlFallback
  finalGatewayUrl = finalGatewayUrl.replace(/\/+$/, "")

  const existing = remote.entries
  const prevManifest = parseManifest(remote.stateText)

  let genFiles = []
  if (agentId !== "grok") {
    genFiles = await cfg.requestAgentConfig({
      agent: agentId,
      gateway: finalGatewayUrl,
      key: remoteKey,
      model: modelId,
      authKey: cfg.gatewayKey || remoteKey,
    })
  }

  let files
  if (agentId === "claude") {
    files = mergeClaude(existing, genFiles.files)
  } else if (agentId === "codex") {
    files = mergeCodex(existing, genFiles.files, { effort })
  } else if (agentId === "opencode") {
    files = mergeOpencode(existing, genFiles.files)
  } else if (agentId === "grok") {
    files = mergeGrok(existing, {
      modelId,
      modelInfo: cfg.modelInfo,
      gatewayUrl: finalGatewayUrl,
      gatewayKey: remoteKey,
      effort,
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
      mode: f.path.endsWith(".credentials.yaml") ? "0600" : "0644",
    }))
  } else {
    throw new RemoteError(`尚未实现 ${def.name} 的配置写入`)
  }

  const prevEntry = prevManifest.agents[agentId] || null
  const backupDir = prevEntry?.backupDir || `${agentId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const knownFiles = new Map((prevEntry?.files || []).map((f) => [f.path, f]))
  const backups = []
  const fileRecords = []
  for (const f of files) {
    const prior = knownFiles.get(f.path)
    if (prior) {
      fileRecords.push(prior)
      continue
    }
    const ex = existing[f.path]
    const existed = !!ex?.exists
    const backupPath = `.magpie-ssh-agents/backups/${backupDir}/${f.path}`
    if (existed) backups.push({ path: f.path, backupPath })
    fileRecords.push({ path: f.path, existed, backup: backupPath })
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
  return probeAfter(transport, cfg, {
    ok: true,
    connected: true,
    agent: agentId,
    model: modelId,
    effort: effort || "",
    gatewayUrl: finalGatewayUrl,
    files: files.map((f) => f.path),
    gatewayUnverified: !gatewayUrl,
  })
}

export async function disconnectAgent(transport, cfg, { agentId }) {
  const def = agentDefinition(agentId)
  if (!def) throw new RemoteError(`不支持的 agent：${agentId}`)
  const remote = await readRemote(transport, [], { candidateUrls: [], gatewayKey: cfg.gatewayKey })
  const manifest = parseManifest(remote.stateText)
  const entry = manifest.agents[agentId]
  if (!entry) throw new RemoteError(`${def.name} 目前不由本插件管理（没有可恢复的备份）`)
  const nextAgents = { ...manifest.agents }
  delete nextAgents[agentId]
  const nextManifest = { version: 1, agents: nextAgents }
  const manifestText = JSON.stringify(nextManifest, null, 2) + "\n"
  await restoreRemote(transport, {
    files: entry.files || [],
    backupDir: entry.backupDir || "",
    manifestText,
  })
  return probeAfter(transport, cfg, { ok: true, disconnected: true, agent: agentId })
}
