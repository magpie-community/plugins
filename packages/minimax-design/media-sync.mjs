import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { bundledMediaProfile, mediaCapability, mediaSpec, mergeMediaParameters } from "./media-capabilities.mjs"
import { mediaProfile } from "./media-profiles.mjs"
import { speechModel } from "./speech.mjs"
import { processAlive } from "./proc.mjs"

const providerID = "provider-magpiedesign"
const adapter = fs.readFileSync(new URL("./media.adapter.js", import.meta.url), "utf8")
const digest = (value) => createHash("sha256").update(value).digest("hex").slice(0, 24)
const validModelID = (value) => typeof value === "string" && value.length > 0 && value.length <= 256 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value)
const isNativeConfig = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() === true

export function mediaPaths(home = os.homedir(), platform = process.platform, appData = process.env.APPDATA, edition = "auto") {
  if (platform !== "darwin" && platform !== "win32") throw new Error("MiniMax Design requires macOS or Windows.")
  if (platform === "win32" && !appData) throw new Error("APPDATA is required on Windows.")
  if (!["auto", "domestic", "global"].includes(edition)) throw new Error("edition must be auto, domestic or global.")
  if (edition === "global" && platform !== "darwin") throw new Error("Global edition support requires macOS.")
  const root = path.join(platform === "darwin" ? path.join(home, "Library/Application Support") : appData, "@hilo")
  const domestic = path.join(root, "desktop", "hub-config.json")
  const global = path.join(root, "MiniMax Hub Global", "hub-config-global.json")
  const entry = path.join(home, ".minimax-design")
  let control = edition === "global" ? global : domestic
  if (platform === "darwin" && edition === "auto" && isNativeConfig(global)) {
    if (!isNativeConfig(domestic)) control = global
    else {
      // Keep an existing binding so disconnect can restore the same edition.
      const bound = fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink() && fs.realpathSync(entry)
      if (bound === fs.realpathSync(path.dirname(global))) control = global
      else if (bound !== fs.realpathSync(path.dirname(domestic))) {
        throw new Error("Both MiniMax Design editions are initialized. Set the plugin option edition to domestic or global.")
      }
    }
  }
  const data = path.dirname(control)
  const configHome = path.isAbsolute(process.env.XDG_CONFIG_HOME ?? "") ? process.env.XDG_CONFIG_HOME : path.join(home, ".config")
  return { platform, control, store: path.join(data, "media-models"),
    stash: path.join(configHome, "magpie", "stash.json"), agentControl: path.join(entry, "hub-config.json"),
    // 0.1.0 pointed the agent at %APPDATA%\@hilo\desktop, so Magpie stashed its
    // record under that path. Windows cannot switch editions, so control is it.
    legacyAgentControl: platform === "win32" ? domestic : null,
    state: path.join(data, ".magpie-media", "ownership.json") }
}

export function prepareAgentPath(paths, home = os.homedir()) {
  const target = path.dirname(paths.control)
  const initialized = paths.platform === "darwin" ? isNativeConfig(paths.control) : fs.existsSync(target)
  if (!initialized) return false
  const entry = path.join(home, ".minimax-design")
  const existing = fs.lstatSync(entry, { throwIfNoEntry: false })
  if (existing && (!existing.isSymbolicLink() || fs.realpathSync(entry) !== fs.realpathSync(target))) {
    throw new Error(`MiniMax Design agent path is occupied: ${entry}. Disconnect before changing editions.`)
  }
  // Magpie follows the final file symlink for atomic JSON writes. Design itself
  // continues to read and replace the native file, never the alias.
  if (path.basename(paths.control) !== "hub-config.json") {
    const alias = path.join(target, "hub-config.json")
    const current = fs.lstatSync(alias, { throwIfNoEntry: false })
    if (!current) fs.symlinkSync(path.basename(paths.control), alias)
    else if (!current.isSymbolicLink() || fs.realpathSync(alias) !== fs.realpathSync(paths.control)) {
      throw new Error(`MiniMax Design config alias is occupied: ${alias}`)
    }
  }
  if (!existing) fs.symlinkSync(target, entry, process.platform === "win32" ? "junction" : "dir")
  return true
}

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")) }
  catch (error) { if (error.code === "ENOENT") return null; throw error }
}

function atomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, text, { flag: "wx", mode: 0o600 })
    fs.renameSync(temporary, file)
  } finally { fs.rmSync(temporary, { force: true }) }
}

export function connection(paths) {
  const providers = readJSON(paths.control)?.config?.customModels ?? {}
  const candidates = Object.entries(providers).filter(([id, entry]) =>
    /^user-custom-magpie(?:-openai-responses|-anthropic)?(?:-\d+)?$/.test(id) &&
    typeof entry?.apiKey === "string" && entry.apiKey)
  let stash, saved
  if (candidates.some(([, entry]) => entry.magpieAgent !== "minimax-design")) {
    // Older connectors have no marker. Magpie records their assigned key and the exact paths it owns.
    stash = readJSON(paths.stash)
    const key = `plugin:minimax-design:${paths.agentControl}`
    const legacy = paths.legacyAgentControl && `plugin:minimax-design:${paths.legacyAgentControl}`
    const record = stash?.[key] ?? (legacy ? stash?.[legacy] : undefined)
    if (record) saved = JSON.parse(record)
    if (legacy && !stash?.[key] && stash?.[legacy]) {
      // Carry the 0.1.0 record over so Magpie still sees its connection and can
      // restore the values it replaced.
      atomic(paths.stash, JSON.stringify({ ...stash, [key]: stash[legacy] }))
    }
  }
  const managed = candidates.filter(([id, entry]) => entry.magpieAgent === "minimax-design" ||
    (saved?.value === entry.apiKey && Object.hasOwn(saved.had, `config.customModels.${id}`)) ||
    (stash === null && id === "user-custom-magpie" && entry.apiKey === "magpie-minimax-design"))
  if (!managed.length) return null
  const entry = managed[0][1]
  if (managed.some(([, candidate]) => candidate.baseUrl !== entry.baseUrl || candidate.apiKey !== entry.apiKey)) {
    throw new Error("MiniMax Design Magpie providers disagree on the gateway connection.")
  }
  const url = new URL(entry.baseUrl)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Invalid MiniMax Design gateway URL.")
  }
  return { baseURL: url.href.replace(/\/$/, ""), key: entry.apiKey }
}

function sourceRoute(model, sourceModels, parameters, requests) {
  if (typeof model.id !== "string") return model.id
  const id = model.id.replace(/^(?:remote-magpie\/)+/, "")
  const matches = (route) => sourceModels.has(route) || speechModel({ id: route }) ||
    bundledMediaProfile({ type: model.kind }, route).source !== "unknown" || !!mediaProfile(model.kind, route)
  const configured = (route) => Object.hasOwn(parameters, route) || Object.hasOwn(requests, route)
  if (!Array.isArray(model.magpie_via) || !model.magpie_via.length) {
    if (matches(id)) return id
    // A one-hop relay often keeps its provider as owned_by. Without via,
    // known profiles and speech models still identify that source.
    const withoutOwner = id.slice(id.indexOf("/") + 1)
    return !model.owned_by || !id.startsWith(`${model.owned_by}/`) || !matches(withoutOwner) ? id : withoutOwner
  }
  const depth = model.magpie_via.length
  if (typeof model.owned_by !== "string" || !model.id.startsWith(`${model.owned_by}/`)) return id
  // Local and relayed routes differ by one prefix. Match only candidates
  // whose source declarations or profiles actually recognize them.
  const parts = model.id.split("/")
  const withOrigin = parts.slice(depth - 1).join("/")
  const withoutOrigin = parts.slice(depth).join("/")
  for (const route of [withOrigin, withoutOrigin]) {
    if (matches(route)) return route
  }
  for (let offset = depth + 1; offset < parts.length - 1; offset++) {
    const route = parts.slice(offset).join("/")
    if (sourceModels.has(route)) return route
  }
  for (const route of [withOrigin, withoutOrigin]) {
    if (configured(route)) return route
  }
  return withOrigin
}

function capabilityParameters(type, capabilities, supported, minimum) {
  const declared = {}
  if (type === "image") {
    for (const [field, key] of Object.entries({ aspectRatios: "aspect_ratio", resolutions: "resolution", sizes: "size",
      qualities: "quality", backgrounds: "background", outputFormats: "output_format" })) {
      const values = capabilities[field]
      if (Array.isArray(values) && values.length) declared[key] = { type: "enum", values }
    }
  }
  if (supported !== undefined && (!supported || typeof supported !== "object" || Array.isArray(supported))) {
    throw new Error("Invalid media supported_parameters.")
  }
  const parameters = mergeMediaParameters(type, declared, supported)
  const limits = [capabilities.maxReferences, capabilities.image_total_limit].filter(value => value != null)
  if (limits.some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error("Invalid media reference limit.")
  const limit = limits.length ? Math.min(...limits) : undefined
  if (limit === 0 || capabilities.edit === false || capabilities.input?.image === false) {
    parameters.input_references = { type: "range", min: 0, max: 0 }
  } else if (limit != null) {
    const range = parameters.input_references
    if (!range) parameters.input_references = { type: "range", min: capabilities.generate === false ? 1 : (minimum ?? 0), max: limit }
    else if (range.max > limit) parameters.input_references = { ...range, max: limit }
  }
  return parameters
}

export async function discoverMedia(gateway, options = {}, providers = {}) {
  const routes = options.imageRoutes ?? {}
  const parameters = options.mediaParameters ?? {}
  const requests = options.mediaRequests ?? {}
  const paused = options.pausedMediaProviders ?? []
  if (!Array.isArray(paused) || paused.some(id => !validModelID(id) || id.endsWith("/"))) {
    throw new Error("pausedMediaProviders must be a list of provider prefixes.")
  }
  const isPaused = ref => paused.some(id => ref.startsWith(`${id}/`))
  const allowlist = options.mediaModelAllowlist ?? {}
  if (typeof allowlist !== "object" || Array.isArray(allowlist) ||
      Object.entries(allowlist).some(([prefix, ids]) => !validModelID(prefix) || prefix.endsWith("/") ||
        !Array.isArray(ids) || !ids.length || !ids.every(validModelID))) {
    throw new Error("mediaModelAllowlist must map provider prefixes to nonempty arrays of relative model IDs.")
  }
  const prefixes = Object.keys(allowlist).sort((a, b) => b.length - a.length)
  for (const [name, entries] of [["mediaParameters", parameters], ["mediaRequests", requests]]) {
    if (typeof entries !== "object" || Array.isArray(entries) ||
        Object.entries(entries).some(([ref, value]) => !validModelID(ref) || !value ||
          typeof value !== "object" || Array.isArray(value))) {
      throw new Error(`${name} must map model IDs to objects.`)
    }
  }
  if (!routes || typeof routes !== "object" || Array.isArray(routes) ||
      Object.entries(routes).some(([from, to]) => !validModelID(from) || !validModelID(to) || from === to) ||
      new Set(Object.values(routes)).size !== Object.keys(routes).length ||
      Object.values(routes).some((to) => Object.hasOwn(routes, to))) {
    throw new Error("imageRoutes must map distinct model IDs without chains or duplicate targets.")
  }
  const response = await fetch(`${gateway.baseURL}/models`, {
    headers: { Authorization: `Bearer ${gateway.key}`, "X-Magpie-Drawers": "1", "X-Magpie-Videomakers": "1" },
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw new Error(`Media discovery returned HTTP ${response.status}.`)
  const body = await response.json()
  if (!Array.isArray(body.data)) throw new Error("Media discovery returned no model catalogue.")
  const sourceModels = new Map(Object.entries(providers).flatMap(([id, provider]) =>
    Object.entries(provider.models ?? {}).map(([modelID, model]) => [`${id}/${modelID}`, model])))
  // Provider IDs can contain slashes, e.g. image-models/rightimage.
  const providerIDs = Object.keys(providers).sort((a, b) => b.length - a.length)
  const populated = new Set(providerIDs.filter(id => Object.keys(providers[id].models ?? {}).length))
  const models = new Map()
  for (const model of body.data) {
    if (typeof model.id === "string" && isPaused(model.id)) continue
    const route = sourceRoute(model, sourceModels, parameters, requests)
    let type = model.kind
    // Seed Audio responds synchronously and does not implement video polling.
    if (type === "video" && route === "volcengine-ark/doubao-seed-audio-1-5-261128") continue
    if (!["image", "video"].includes(type)) {
      if (!speechModel({ ...model, id: route }) &&
          !speechModel(sourceModels.get(model.id) ?? sourceModels.get(route) ?? {})) continue
      type = "speech"
    }
    if (!validModelID(model.id)) {
      throw new Error("Media discovery returned an invalid model ID.")
    }
    const name = model.magpie_label ?? model.display_name ?? model.id
    if (typeof name !== "string" || !name.trim()) throw new Error("Media discovery returned an invalid model name.")
    models.set(`${type}:${model.id}`, { ref: model.id, route, type, name: name.slice(0, 60),
      images: model.modalities?.input?.includes("image") === true ||
        model.supported_endpoint_types?.includes("image-edit") === true, owner: model.owned_by,
      imageOnly: model.modalities?.output?.includes("image") === true && !model.modalities.output.includes("text"),
      mediaRequest: model.media_request,
      sourceCapabilities: model.capabilities,
      parameters: type === "speech" && Array.isArray(model.supported_parameters) ? undefined : model.supported_parameters })
  }
  for (const [from, to] of Object.entries(routes)) {
    const model = models.get(`image:${from}`)
    if (!model) continue
    const replacement = models.get(`image:${to}`)
    const provider = providerIDs.find(id => to.startsWith(`${id}/`))
    if (isPaused(to) || (!replacement && provider && providers[provider].mediaCatalogRefreshed && !sourceModels.has(to))) {
      models.delete(`image:${from}`)
      continue
    }
    if (!replacement) throw new Error(`Configured image route is unavailable: ${to}`)
    models.set(`image:${model.ref}`, { ...replacement, ref: model.ref, name: model.name, requestModel: replacement.ref })
    models.delete(`image:${replacement.ref}`)
  }
  for (const model of models.values()) {
    const ref = model.requestModel ?? model.ref
    const source = sourceModels.get(ref) ?? sourceModels.get(model.route)
    // During startup or a failed vendor refresh the host can list routes before
    // the source plugin has published its models. A populated list is authoritative.
    if (model.type !== "speech" && model.parameters === undefined && model.mediaRequest === undefined &&
        model.sourceCapabilities === undefined && (source || !populated.has(providerIDs.find(id => model.route.startsWith(`${id}/`))))) {
      model.pluginCacheKey = digest(JSON.stringify([gateway.baseURL, gateway.key, model.type, model.ref, ref,
        model.route, model.owner, model.images, model.imageOnly, parameters[ref] ?? parameters[model.route],
        requests[ref] ?? requests[model.route], mediaProfile(model.type, model.route, ref === model.route) ?? null]))
    }
    if (!source && !model.sourceCapabilities) continue
    const minimum = mediaProfile(model.type, model.route)?.parameters?.input_references?.min
    const gatewayParameters = capabilityParameters(model.type, model.sourceCapabilities ?? {}, model.parameters,
      source?.supported_parameters?.input_references?.min ?? minimum)
    const capabilities = { ...source?.capabilities, ...model.sourceCapabilities }
    model.sourceCapabilities = capabilities
    if (source?.media_request !== undefined && model.mediaRequest !== undefined) {
      for (const mapping of [source.media_request, model.mediaRequest]) {
        if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw new Error("Invalid media_request mapping.")
      }
      model.mediaRequest = { ...source.media_request, ...model.mediaRequest }
    } else model.mediaRequest ??= source?.media_request
    if (source?.modalities?.input?.includes("image") || capabilities.input?.image === true) model.images = true
    if (model.type === "image" && capabilities.editModel && model.route.startsWith("image-models/wavespeed/")) {
      model.editCapabilities = sourceModels.get(`image-models/wavespeed/${capabilities.editModel}`)?.capabilities
    }
    const local = capabilityParameters(model.type, source?.capabilities ?? {}, source?.supported_parameters, minimum)
    const combined = mergeMediaParameters(model.type, local, gatewayParameters)
    if (Object.keys(combined).length) {
      if (model.parameters === undefined && !Object.keys(gatewayParameters).length) model.parameterSource = "plugin-config"
      model.parameters = combined
    }
  }
  const catalogue = [...models.values()].filter(({ ref }) => {
    const prefix = prefixes.find(id => ref.startsWith(`${id}/`))
    return !prefix || allowlist[prefix].includes(ref.slice(prefix.length + 1))
  })
  for (const model of catalogue) {
    const ref = model.requestModel ?? model.ref
    const manualRequest = Object.hasOwn(requests, ref) ? requests[ref] : Object.hasOwn(requests, model.route) ? requests[model.route] : undefined
    if (manualRequest) model.mediaRequest = { ...manualRequest, ...model.mediaRequest }
    const manual = Object.hasOwn(parameters, ref) ? parameters[ref] : Object.hasOwn(parameters, model.route) ? parameters[model.route] : undefined
    if (!manual) continue
    if (model.parameters === undefined) model.parameterSource = "plugin-options"
    model.parameters = mergeMediaParameters(model.type, manual, model.parameters)
  }
  return catalogue
}

function sdVideoName(model) {
  if (model.type !== "video") return
  const route = model.route ?? model.ref.replace(/^(?:remote-magpie\/)+/, "")
  if (!/^(?:xiaoyunque|volcengine-ark)\//.test(route)) return
  const label = /(?:doubao-)?seedance[ _-]?(\d+)[.-](\d+)((?:-[a-z]+)*)/i
  if (!label.test(model.name)) return
  return model.name.replace(label, (_, major, minor, variant) => {
    const suffix = variant.replace(/-([a-z])/gi, (_, letter) => ` ${letter.toUpperCase()}`)
    return `豆包视频 SD ${major}.${minor}${suffix}`
  }).slice(0, 60)
}

const mediaID = model => `custom-${digest(`${model.type}:${model.ref}`)}`

const LOCK_OWNER = "owner.json"
const LOCK_UNOWNED_AGE = 60000

function staleLock(lock) {
  let age
  try { age = Date.now() - fs.statSync(lock).mtimeMs }
  catch { return true }
  let owner = null
  try { owner = readJSON(path.join(lock, LOCK_OWNER)) }
  catch { owner = null }
  return owner ? !processAlive(owner.pid) : age > LOCK_UNOWNED_AGE
}

// A killed host leaves the directory behind. Claim a stale lock by renaming it
// first, so two waiting syncs cannot both take it over.
function acquireLock(lock) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.mkdirSync(lock)
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      if (attempt > 2 || !staleLock(lock)) throw error
      const claimed = `${lock}.stale-${randomUUID()}`
      try { fs.renameSync(lock, claimed) }
      catch (renameError) { if (renameError.code !== "ENOENT") throw renameError }
      fs.rmSync(claimed, { recursive: true, force: true })
      continue
    }
    try {
      fs.writeFileSync(path.join(lock, LOCK_OWNER), JSON.stringify({ pid: process.pid, since: Date.now() }))
    } catch (error) {
      fs.rmSync(lock, { recursive: true, force: true })
      throw error
    }
    return
  }
}

export function applyMedia(paths, gateway, catalogue, { deferOverflow = false } = {}) {
  const state = readJSON(paths.state)
  if (!gateway && !state) return { models: 0, connected: false }
  if (state && (state.version !== 1 || !Array.isArray(state.ids) ||
      state.ids.some((id) => typeof id !== "string" || !/^custom-[a-f0-9]{24}$/.test(id)))) {
    throw new Error("Invalid Magpie media ownership record.")
  }
  fs.mkdirSync(paths.store, { recursive: true, mode: 0o700 })
  const config = path.join(paths.store, "config.json")
  const lock = `${config}.lock`
  acquireLock(lock)
  try {
    const current = readJSON(config) ?? { version: 1, providers: [], models: [] }
    if (current.version !== 1 || !Array.isArray(current.providers) || !Array.isArray(current.models)) {
      throw new Error("Unsupported or damaged Design media store.")
    }
    const owned = new Set(state?.ids ?? [])
    if (!state && current.providers.some((provider) => provider.id === providerID)) throw new Error("Magpie media provider ID is already in use.")
    const ownModels = new Map(current.models.filter((model) => owned.has(model.id)).map((model) => [model.id, model]))
    const others = current.models.filter((model) => !owned.has(model.id))
    const providers = current.providers.filter((provider) => provider.id !== providerID)
    // Keep only validated projections, separate from credentials and ownership.
    const cacheFile = path.join(path.dirname(paths.state), "plugin-capabilities.json")
    const cached = gateway && state ? readJSON(cacheFile) : null
    // Keep switches across transient withdrawals, without retaining withdrawn capabilities.
    const scope = gateway && digest(JSON.stringify([gateway.baseURL, gateway.key]))
    const disabled = new Set(scope && state?.scope === scope ? state.disabled : [])
    const oldProvider = current.providers.find((provider) => provider.id === providerID)
    if (gateway && oldProvider?.baseUrl === gateway.baseURL && oldProvider.headers?.[0]?.value === gateway.key) {
      for (const [id, model] of ownModels) {
        if (model.enabled === false) disabled.add(id)
        else disabled.delete(id)
      }
    }
    const deferred = []
    const slots = Math.max(0, 200 - others.length)
    if (deferOverflow && catalogue.length > slots) {
      const priority = model => ownModels.has(mediaID(model)) ? 0 : model.ref.startsWith("remote-magpie/") ? 2 : 1
      const admitted = new Set(catalogue.map(model => ({ model, rank: priority(model) }))
        .sort((a, b) => a.rank - b.rank).slice(0, slots).map(item => item.model))
      catalogue = catalogue.filter(model => {
        if (admitted.has(model)) return true
        deferred.push(model.ref)
        return false
      })
    }
    const projections = {}
    const capabilities = []
    const now = Date.now()
    const entries = gateway ? catalogue.map((model, index) => {
      const id = mediaID(model)
      capabilities[index] = mediaCapability(model)
      if (model.requestModel) capabilities[index].requestModel = model.requestModel
      if (others.some((existing) => existing.id === id)) throw new Error("A media model ID is already in use.")
      if (!owned.has(id) && fs.existsSync(path.join(paths.store, "models", id))) throw new Error("An unmanaged media model directory is already in use.")
      const previous = ownModels.get(id)
      const alias = sdVideoName(model)
      const name = alias ?? model.name
      const upstreamModel = alias ? `magpie-video/${id}` : model.ref
      const key = model.pluginCacheKey
      if (key && model.sourceCapabilities !== undefined) projections[key] = capabilities[index]
      else if (key && cached?.[key] && previous?.provider === providerID && previous.type === model.type &&
          (previous.upstreamModel === model.ref || previous.upstreamModel === upstreamModel)) {
        capabilities[index] = cached[key]
        projections[key] = cached[key]
      }
      // Keep the gateway route out of the display alias and the cached source projection.
      if (alias) capabilities[index] = { ...capabilities[index], requestModel: model.ref }
      return {
        id, name, type: model.type, provider: providerID, upstreamModel,
        spec: { kind: "own" }, adapter: { kind: "own" }, enabled: previous?.enabled ?? !disabled.has(id),
        createdAt: previous?.createdAt ?? now, updatedAt: previous?.name === name ? previous.updatedAt : now,
        pollIntervalSec: 5, timeoutMin: 30, outputsPerTask: capabilities[index].outputsPerTask ?? 1,
      }
    }) : []
    const modelCount = others.length + entries.length
    const providerCount = providers.length + (gateway ? 1 : 0)
    if (modelCount > 200 || providerCount > 50) {
      throw new Error(`Design's media limit would be exceeded (${modelCount}/200 models, ${providerCount}/50 providers). ` +
        `Free ${Math.max(0, modelCount - 200)} model and ${Math.max(0, providerCount - 50)} provider slots. No models were truncated.`)
    }
    if (gateway) providers.push({
      id: providerID, name: "Magpie", template: "custom", baseUrl: gateway.baseURL,
      headers: [{ name: "Authorization", prefix: "Bearer ", secret: true, value: gateway.key }],
      createdAt: current.providers.find((provider) => provider.id === providerID)?.createdAt ?? now,
    })
    const next = { ...current, providers, models: [...others, ...entries] }
    const pending = { version: 1, scope, disabled: [...disabled], ids: [...new Set([...owned, ...entries.map((entry) => entry.id)])] }
    const pendingText = JSON.stringify(pending)
    if (pendingText !== JSON.stringify(state)) atomic(paths.state, pendingText)
    for (const [index, entry] of entries.entries()) {
      const folder = path.join(paths.store, "models", entry.id)
      const capability = capabilities[index]
      const files = { "spec.json": JSON.stringify(mediaSpec(capability), null, 2),
        "adapter.js": adapter.replace("const capability = null", () => `const capability = ${JSON.stringify(capability)}`) }
      for (const [name, text] of Object.entries(files)) {
        const file = path.join(folder, name)
        if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) continue
        atomic(file, text)
        entry.updatedAt = now
      }
    }
    if (JSON.stringify(next) !== JSON.stringify(current)) atomic(config, JSON.stringify(next, null, 2) + "\n")
    const kept = new Set(entries.map((entry) => entry.id))
    for (const id of owned) if (!kept.has(id)) fs.rmSync(path.join(paths.store, "models", id), { recursive: true, force: true })
    if (Object.keys(projections).length) {
      const text = JSON.stringify(projections)
      if (text !== JSON.stringify(cached)) atomic(cacheFile, text)
    } else fs.rmSync(cacheFile, { force: true })
    if (!gateway) fs.rmSync(paths.state)
    else if (pending.ids.length !== kept.size) atomic(paths.state, JSON.stringify({ ...pending, ids: [...kept] }))
    return { models: entries.length, connected: !!gateway, remainingSlots: 200 - modelCount, deferred }
  } finally { fs.rmSync(lock, { recursive: true, force: true }) }
}

export async function syncMedia(paths, options = {}, providers = {}) {
  const gateway = connection(paths)
  const catalogue = gateway ? await discoverMedia(gateway, options, providers) : []
  if (JSON.stringify(connection(paths)) !== JSON.stringify(gateway)) throw new Error("Design connection changed during discovery.")
  return applyMedia(paths, gateway, catalogue, { deferOverflow: true })
}
