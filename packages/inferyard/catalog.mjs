import { normalizeServiceBaseUrl } from "./endpoint.mjs"

export const PROVIDER_ID = "inferyard"
export const SDK_NPM = "@ai-sdk/openai-compatible"
export const VIRTUAL_BASE_URL = "http://inferyard.local.invalid/v1"
export const CURRENT_MODEL = "current"

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"])

function cleanText(value) {
  return typeof value === "string" ? value.trim() : ""
}

function validPort(value) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0
}

export function slugify(value, fallback = "item") {
  const slug = cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return slug || fallback
}

export function upstreamModelOf(service) {
  return cleanText(service?.served_model) || cleanText(service?.model_name) || cleanText(service?.model)
}

function engineLabelOf(service, tunnel) {
  return cleanText(service?.engine_name) || cleanText(service?.family) || cleanText(tunnel?.engine_name)
}

function resolveLocalTarget(service) {
  const rawEndpoint = cleanText(service?.endpoint)
  const port = validPort(service?.port)
  const raw = rawEndpoint || (port ? `http://127.0.0.1:${port}` : "")
  if (!raw) return null
  try {
    return normalizeServiceBaseUrl(raw, { allowWildcard: true })
  } catch {
    return null
  }
}

function resolveTunnelTarget(tunnel) {
  const rawUrl = cleanText(tunnel?.local_url)
  const port = validPort(tunnel?.local_port)
  const raw = rawUrl || (port ? `http://127.0.0.1:${port}` : "")
  if (!raw) return null
  try {
    return normalizeServiceBaseUrl(raw, { allowWildcard: false })
  } catch {
    return null
  }
}

function limitFor(contextSize) {
  const ctx = Number(contextSize)
  if (!Number.isFinite(ctx) || ctx <= 0) return undefined
  const context = Math.trunc(ctx)
  const output = Math.min(context, Math.max(1024, Math.floor(context / 4)), 32768)
  return { context, output }
}

function modelDescriptor(id, candidate) {
  const baseName = candidate.engineLabel
    ? `${candidate.upstreamModel} (${candidate.engineLabel})`
    : candidate.upstreamModel
  const displayName = candidate.scope === "remote" ? `[${candidate.nodeName}] ${baseName}` : baseName
  const limit = limitFor(candidate.contextSize)
  return {
    id,
    providerID: PROVIDER_ID,
    name: displayName,
    api: { id, url: VIRTUAL_BASE_URL, npm: SDK_NPM },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    ...(limit ? { limit } : {}),
    tool_call: true,
    modalities: { input: ["text"], output: ["text"] },
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall: true,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    status: "active",
  }
}

// Studio's gateway sends "current" to the model selected in Studio, so a pick of it
// survives switching models. It is listed even with nothing running, or the pick
// would be dropped as gone. Studio versions without the gateway field have no "current".
function currentRoute(gateway) {
  if (gateway?.current_model !== CURRENT_MODEL) return null
  try {
    const target = normalizeServiceBaseUrl(cleanText(gateway.base_url), { allowWildcard: false })
    return {
      id: CURRENT_MODEL,
      upstreamModel: CURRENT_MODEL,
      baseURL: target.baseURL,
      port: target.port,
      scope: "gateway",
    }
  } catch {
    return null
  }
}

function safeKey(candidateId) {
  return FORBIDDEN_KEYS.has(candidateId) ? `model-${candidateId}` : candidateId
}

// Build OpenCode/Magpie model definitions and per-model loopback routing entries
// from Studio MCP snapshots (local services + online remote nodes with active local tunnels).
export function buildCatalog({ localServices = [], nodes = [], tunnels = [], gateway } = {}) {
  const tunnelMap = new Map()
  for (const tunnel of Array.isArray(tunnels) ? tunnels : []) {
    const nodeId = cleanText(tunnel?.node_id)
    const serviceId = cleanText(tunnel?.service_id)
    if (!nodeId || !serviceId) continue
    const target = resolveTunnelTarget(tunnel)
    if (!target) continue
    const key = `${nodeId}\0${serviceId}`
    if (!tunnelMap.has(key)) {
      tunnelMap.set(key, { tunnel, target })
    }
  }

  const candidates = []

  for (const service of Array.isArray(localServices) ? localServices : []) {
    if (service?.state !== "running") continue
    const upstreamModel = upstreamModelOf(service)
    if (!upstreamModel) continue
    const target = resolveLocalTarget(service)
    if (!target) continue
    const engineLabel = engineLabelOf(service)
    candidates.push({
      scope: "local",
      nodeId: "local",
      nodeName: "",
      nodeSlug: "",
      serviceId: cleanText(service?.service_id),
      upstreamModel,
      engineLabel,
      engineSlug: slugify(engineLabel, "engine"),
      baseURL: target.baseURL,
      port: target.port,
      contextSize: service?.context_size,
    })
  }

  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node?.online !== true) continue
    const record = node?.record && typeof node.record === "object" ? node.record : node
    const nodeId = cleanText(record?.node_id)
    if (!nodeId || nodeId === "local") continue
    const services = Array.isArray(node?.services) ? node.services : []
    for (const service of services) {
      if (service?.state !== "running") continue
      const serviceId = cleanText(service?.service_id)
      if (!serviceId) continue
      const matched = tunnelMap.get(`${nodeId}\0${serviceId}`)
      if (!matched) continue
      const upstreamModel = upstreamModelOf(service)
      if (!upstreamModel) continue
      const nodeName =
        cleanText(record?.display_name) ||
        cleanText(record?.hostname) ||
        cleanText(matched.tunnel?.node_name) ||
        nodeId
      const engineLabel = engineLabelOf(service, matched.tunnel)
      candidates.push({
        scope: "remote",
        nodeId,
        nodeName,
        nodeSlug: slugify(nodeName, slugify(nodeId, "node")),
        serviceId,
        upstreamModel,
        engineLabel,
        engineSlug: slugify(engineLabel, "engine"),
        baseURL: matched.target.baseURL,
        port: matched.target.port,
        contextSize: service?.context_size,
      })
    }
  }

  const baseIds = candidates.map((c) => (c.scope === "local" ? c.upstreamModel : `${c.nodeSlug}/${c.upstreamModel}`))
  const baseCounts = new Map()
  for (const id of baseIds) baseCounts.set(id, (baseCounts.get(id) ?? 0) + 1)

  const pass1Ids = candidates.map((c, idx) => {
    const base = baseIds[idx]
    return baseCounts.get(base) === 1 ? base : `${base}@${c.engineSlug}`
  })
  const pass1Counts = new Map()
  for (const id of pass1Ids) pass1Counts.set(id, (pass1Counts.get(id) ?? 0) + 1)

  const pass2Ids = candidates.map((c, idx) => {
    const id1 = pass1Ids[idx]
    return pass1Counts.get(id1) === 1 ? id1 : `${id1}@${c.port}`
  })

  const used = new Set()
  const models = {}
  const routes = new Map()

  const current = currentRoute(gateway)
  if (current) {
    const selected = gateway.current_target
    const serving = candidates.find(
      (c) => c.serviceId === cleanText(selected?.service_id) && c.nodeId === (cleanText(selected?.node_id) || "local"),
    )
    used.add(CURRENT_MODEL)
    models[CURRENT_MODEL] = modelDescriptor(CURRENT_MODEL, {
      upstreamModel: CURRENT_MODEL,
      contextSize: serving?.contextSize,
    })
    routes.set(CURRENT_MODEL, current)
  }

  candidates.forEach((candidate, idx) => {
    let id = safeKey(pass2Ids[idx])
    if (used.has(id)) {
      const suffix = slugify(candidate.serviceId, String(idx + 1))
      let attempt = `${id}-${suffix}`
      let n = 2
      while (used.has(attempt)) {
        attempt = `${id}-${suffix}-${n++}`
      }
      id = safeKey(attempt)
    }
    used.add(id)
    models[id] = modelDescriptor(id, candidate)
    routes.set(id, {
      id,
      upstreamModel: candidate.upstreamModel,
      baseURL: candidate.baseURL,
      port: candidate.port,
      scope: candidate.scope,
      nodeId: candidate.nodeId,
      nodeName: candidate.nodeName,
      serviceId: candidate.serviceId,
      engineLabel: candidate.engineLabel,
    })
  })

  return { models, routes }
}

export async function discoverCatalog(mcpClient, signal) {
  const [servicesRes, nodesRes, tunnelsRes] = await Promise.allSettled([
    mcpClient.callTool("services_list", {}, signal),
    mcpClient.callTool("nodes_list", {}, signal),
    mcpClient.callTool("tunnels_list", {}, signal),
  ])
  if (servicesRes.status === "rejected") {
    throw servicesRes.reason
  }
  const localServices = Array.isArray(servicesRes.value?.services) ? servicesRes.value.services : []
  const remoteReady = nodesRes.status === "fulfilled" && tunnelsRes.status === "fulfilled"
  const nodes = remoteReady && Array.isArray(nodesRes.value?.nodes) ? nodesRes.value.nodes : []
  const tunnels = remoteReady && Array.isArray(tunnelsRes.value?.tunnels) ? tunnelsRes.value.tunnels : []
  return buildCatalog({ localServices, nodes, tunnels, gateway: servicesRes.value?.gateway })
}
