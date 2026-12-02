// Cache keepalive: after a reply that used a prompt cache, send the same
// request again just before the vendor's TTL runs out, with the output cut
// to one token. The replay keeps the cache's prefix identical, so the ping
// is billed as a cache read instead of the next turn paying to write the
// whole prompt again.
//
// It is off by default. The bodies held for a ping live in memory only,
// bounded by maxConversations, and are never written to disk. The page's
// settings and the status this module reports carry no prompt text.
//
// The shape follows the devin CLI's cache_keepalive.rs (285 s, max_tokens
// 1, the same request) and cachebeat's inactivity rule: the next real
// request cancels a conversation's timer and its own reply starts it again.

import { createHash } from "node:crypto"

import { providerProfile } from "./providers.mjs"

export const DEFAULT_PROVIDERS = {
  anthropic: true,
  kimi: true,
  openai: true,
  deepseek: true,
  codex: true,
}

export const DEFAULT_SETTINGS = {
  enabled: false,
  providers: { ...DEFAULT_PROVIDERS },
  intervalOverride: 0,
  maxPings: 6,
  minPromptTokens: 1024,
  maxConversations: 32,
}

const FLOOR_SECONDS = 60
const MAX_SECONDS = 86_385
const MAX_BODY_BYTES = 8_000_000

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

function text(value) {
  return typeof value === "string" ? value.trim() : ""
}

export function normalizeSettings(raw) {
  const value = raw && typeof raw === "object" ? raw : {}
  const providers = { ...DEFAULT_PROVIDERS }
  if (value.providers && typeof value.providers === "object") {
    for (const [id, on] of Object.entries(value.providers)) {
      if (/^[a-z0-9_-]{1,40}$/.test(id)) providers[id] = on === true
    }
  }
  const interval = Number(value.intervalOverride)
  const maxPings = Number(value.maxPings)
  const minPrompt = Number(value.minPromptTokens)
  const maxConversations = Number(value.maxConversations)
  return {
    enabled: value.enabled === true,
    providers,
    intervalOverride: Number.isFinite(interval) && interval >= 5 && interval <= MAX_SECONDS ? Math.round(interval) : 0,
    maxPings: Number.isInteger(maxPings) && maxPings >= 1 && maxPings <= 50 ? maxPings : DEFAULT_SETTINGS.maxPings,
    minPromptTokens: Number.isInteger(minPrompt) && minPrompt >= 256 && minPrompt <= 200_000 ? minPrompt : DEFAULT_SETTINGS.minPromptTokens,
    maxConversations: Number.isInteger(maxConversations) && maxConversations >= 1 && maxConversations <= 128 ? maxConversations : DEFAULT_SETTINGS.maxConversations,
  }
}

function blocks(value) {
  if (typeof value === "string") return [value]
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    if (typeof item === "string") return item
    if (item && typeof item === "object") return text(item.text) || text(item.content) || ""
    return ""
  }).filter(Boolean)
}

// systemAndTools is the part every turn of a conversation shares. Two
// requests with different prompts or tools are different conversations,
// so a subagent's or a permission check's reply does not cancel its lead's
// timer.
function systemAndTools(body) {
  const b = body && typeof body === "object" ? body : {}
  const system = [
    ...blocks(b.system),
    ...blocks(b.systemInstruction?.parts ?? b.system_instruction?.parts),
    ...(Array.isArray(b.messages) ? b.messages.filter((m) => m?.role === "system" || m?.role === "developer").flatMap((m) => blocks(m.content)) : []),
    text(b.instructions),
  ]
  const tools = []
  for (const tool of Array.isArray(b.tools) ? b.tools : []) {
    const name = text(tool?.name) || text(tool?.function?.name) || text(tool?.functionDeclarations?.[0]?.name)
    if (name) tools.push(name)
  }
  return { system, tools }
}

function firstUser(body) {
  const b = body && typeof body === "object" ? body : {}
  if (!Array.isArray(b.messages)) return blocks(b.input).slice(0, 1)
  for (const message of b.messages) {
    if (message?.role !== "user") continue
    const words = blocks(message.content)
    if (words.length) return words
  }
  return []
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16)
}

export function conversationKey(body, ctx = {}) {
  const session = text(ctx.session)
  const agent = text(ctx.agent)
  const shared = systemAndTools(body)
  const group = hash(JSON.stringify([shared.system, shared.tools]))
  if (session) return { key: `${session}\u0000${agent}\u0000${group}`, shared: group }
  return { key: `${agent}\u0000${group}\u0000${hash(JSON.stringify(firstUser(body)))}`, shared: group }
}

// providerOfModel splits the client's model id into the provider magpie
// routes by and the model the vendor names. A group or auto id keeps its
// first segment; the family is then found from the model.
export function providerOfModel(ctx = {}) {
  const asked = text(ctx.model)
  const slash = asked.indexOf("/")
  const provider = slash > 0 ? asked.slice(0, slash) : ""
  const model = slash > 0 ? asked.slice(slash + 1) : asked
  return { provider, model, profile: providerProfile(provider, "", model) }
}

// usageOf reads the client-facing reply the gateway handed the agent, in
// whichever protocol the agent speaks.
export function usageOf(protocol, reply) {
  const r = reply && typeof reply === "object" ? reply : {}
  if (protocol === "anthropic") {
    const u = r.usage && typeof r.usage === "object" ? r.usage : null
    if (!u) return null
    const cacheRead = num(u.cache_read_input_tokens)
    const cacheWrite = num(u.cache_creation_input_tokens)
    const input = num(u.input_tokens)
    return {
      input,
      output: num(u.output_tokens),
      cacheRead,
      cacheWrite,
      cacheWrite1h: num(u.cache_creation?.ephemeral_1h_input_tokens),
      prompt: input + cacheRead + cacheWrite,
    }
  }
  if (protocol === "responses") {
    const u = r.usage && typeof r.usage === "object" ? r.usage : null
    if (!u) return null
    const details = u.input_tokens_details && typeof u.input_tokens_details === "object" ? u.input_tokens_details : {}
    const cacheRead = num(details.cached_tokens)
    const cacheWrite = num(details.cache_write_tokens)
    const prompt = num(u.input_tokens) || num(u.prompt_tokens)
    return {
      input: Math.max(0, prompt - cacheRead - cacheWrite),
      output: num(u.output_tokens),
      cacheRead,
      cacheWrite,
      cacheWrite1h: num(details.cache_write_1h_tokens),
      prompt: prompt || cacheRead + cacheWrite,
    }
  }
  if (protocol === "gemini") {
    const u = r.usageMetadata && typeof r.usageMetadata === "object" ? r.usageMetadata : null
    if (!u) return null
    const cacheRead = num(u.cachedContentTokenCount)
    const prompt = num(u.promptTokenCount)
    return {
      input: Math.max(0, prompt - cacheRead),
      output: num(u.candidatesTokenCount),
      cacheRead,
      cacheWrite: 0,
      cacheWrite1h: 0,
      prompt: prompt || cacheRead,
    }
  }
  const u = r.usage && typeof r.usage === "object" ? r.usage : null
  if (!u) return null
  const details = u.prompt_tokens_details && typeof u.prompt_tokens_details === "object" ? u.prompt_tokens_details : {}
  const cacheRead = num(details.cached_tokens)
  const cacheWrite = num(details.cache_write_tokens)
  const prompt = num(u.prompt_tokens) || num(u.input_tokens)
  return {
    input: Math.max(0, prompt - cacheRead - cacheWrite),
    output: num(u.completion_tokens) || num(u.output_tokens),
    cacheRead,
    cacheWrite,
    cacheWrite1h: num(details.cache_write_1h_tokens),
    prompt: prompt || cacheRead + cacheWrite,
  }
}

// longTtl is the TTL a request asks for, in seconds; 0 when it asks for
// none. Anthropic and Kimi say it in cache_control or prompt_cache_options;
// OpenAI says it in prompt_cache_options or prompt_cache_retention.
export function longTtl(body, depth = 0) {
  if (!body || typeof body !== "object" || depth > 8) return 0
  if (body.cache_control && typeof body.cache_control === "object" && body.cache_control.ttl === "1h") return 3600
  if (body.prompt_cache_options && typeof body.prompt_cache_options === "object") {
    if (body.prompt_cache_options.ttl === "12h") return 43200
    if (body.prompt_cache_options.ttl === "1h") return 3600
  }
  if (body.prompt_cache_retention === "24h") return 86400
  for (const value of Object.values(body)) {
    const seconds = longTtl(value, depth + 1)
    if (seconds) return seconds
  }
  return 0
}

// keepaliveInterval is when the next ping is due: just before the vendor's
// own TTL, or earlier when the usage ledger has seen a miss that early.
// A lower bound alone never shortens it: a hit at 60 s does not mean the
// cache dies at 60 s.
export function keepaliveInterval(profile, model, body, usage, observed = null) {
  let seconds = num(profile?.keepaliveSeconds)
  if (seconds <= 0) return 0
  const asked = longTtl(body)
  // A request that asked for a long cache, or a reply that reports a
  // one-hour write, is pinged just before that TTL. The ledger's earliest
  // miss was seen on conversations whose TTL is unknown, so it does not
  // shorten this one.
  const long = asked > 0 || (usage?.cacheWrite1h > 0 && (profile.id === "anthropic" || profile.id === "kimi"))
  if (long) {
    seconds = (asked > 0 ? asked : 3600) - 15
  } else {
    if (profile.id === "openai" && !/^gpt-(6|5\.(?:[6-9]|\d{2}))/i.test(text(model))) seconds = 285
    if (observed && observed.status !== "not-counted" && num(observed.upperSeconds) > 0) {
      seconds = Math.min(seconds, Math.max(120, Math.round(observed.upperSeconds * 0.8)))
    }
  }
  return Math.max(FLOOR_SECONDS, Math.min(MAX_SECONDS, Math.round(seconds)))
}

export function replayBody(body, protocol) {
  let value
  try {
    value = typeof body === "string" ? JSON.parse(body) : structuredClone(body)
  } catch {
    return null
  }
  if (!value || typeof value !== "object") return null
  value.stream = false
  delete value.stream_options
  if (protocol === "anthropic") value.max_tokens = 1
  else if (protocol === "responses") value.max_output_tokens = 1
  else if (protocol === "gemini") {
    const config = value.generationConfig && typeof value.generationConfig === "object" ? value.generationConfig : {}
    value.generationConfig = { ...config, maxOutputTokens: 1 }
  } else if ("max_completion_tokens" in value) value.max_completion_tokens = 1
  else value.max_tokens = 1
  return value
}

export function replayPath(ctx = {}) {
  const path = text(ctx.path)
  if (path.startsWith("/")) return path
  if (ctx.protocol === "anthropic") return "/v1/messages"
  if (ctx.protocol === "responses") return "/v1/responses"
  if (ctx.protocol === "chat") return "/v1/chat/completions"
  return ""
}

function gatewayBase(value) {
  let base = text(value) || "127.0.0.1:3425"
  base = base.replace(/^(0\.0\.0\.0|\[::\]|\[::1\]):/, "127.0.0.1:")
  if (!/^https?:\/\//i.test(base)) base = `http://${base}`
  return base.replace(/\/$/, "")
}

const realTimers = {
  set: (fn, ms) => {
    const timer = setTimeout(fn, ms)
    timer?.unref?.()
    return timer
  },
  clear: (timer) => clearTimeout(timer),
  now: () => Date.now(),
}

// createKeeper returns the hook's lifecycle. Everything it touches that a
// test would rather control (fetch, timers, settings, observed TTLs and
// status) comes in through deps.
export function createKeeper(deps = {}) {
  const timers = deps.timers || realTimers
  const fetchImpl = deps.fetchImpl || ((...args) => fetch(...args))
  const gateway = gatewayBase(deps.gateway)
  const settings = deps.settings || (() => DEFAULT_SETTINGS)
  const observed = deps.observed || (() => null)
  const writeStatus = deps.status || (() => {})
  const logger = deps.log || (() => {})
  const keeps = new Map()
  const replays = new Map()
  const recent = []
  const totals = { pings: 0, cacheRead: 0, output: 0, misses: 0, stopped: 0 }

  const now = () => (timers.now || Date.now)()

  function snapshot(extra = {}) {
    return {
      updatedAt: new Date(now()).toISOString(),
      enabled: settings().enabled,
      conversations: [...keeps.values()].map((keep) => ({
        provider: keep.provider,
        model: keep.model,
        profile: keep.profileId,
        pings: keep.n,
        misses: keep.misses,
        promptTokens: keep.prompt,
        cacheRead: keep.cacheRead,
        lastAt: keep.lastAt ? new Date(keep.lastAt).toISOString() : null,
        nextAt: keep.nextAt ? new Date(keep.nextAt).toISOString() : null,
      })),
      recent: recent.slice(-12),
      totals: { ...totals },
      ...extra,
    }
  }

  function report(extra) {
    try { writeStatus(snapshot(extra)) } catch {}
  }

  function stopKeep(key, why) {
    const keep = keeps.get(key)
    if (!keep) return
    keeps.delete(key)
    if (keep.timer) timers.clear(keep.timer)
    keep.ctl?.abort()
    if (why) {
      recent.push({
        provider: keep.provider,
        model: keep.model,
        profile: keep.profileId,
        pings: keep.n,
        cacheRead: keep.cacheRead,
        stopped: why,
        at: new Date(now()).toISOString(),
      })
      while (recent.length > 32) recent.shift()
      totals.stopped++
    }
    report({ lastStopped: why || "" })
  }

  function stopAll() {
    for (const key of [...keeps.keys()]) stopKeep(key, "off")
    report()
  }

  function next(keep, from) {
    const wait = Math.max(0, keep.intervalMs - Math.max(0, now() - from))
    keep.nextAt = now() + wait
    keep.timer = timers.set(() => run(keep), wait)
  }

  async function run(keep) {
    keep.timer = null
    if (keeps.get(keep.key) !== keep) return
    const current = settings()
    if (!current.enabled || current.providers[keep.profileId] !== true) {
      stopKeep(keep.key, "off")
      return
    }
    keep.n++
    const sentAt = now()
    keep.lastAt = sentAt
    const ctl = (keep.ctl = new AbortController())
    replays.set(keep.key, sentAt)
    const headers = {
      "content-type": "application/json",
      "user-agent": "magpie-cache-keepalive",
      "x-codex-turn-metadata": JSON.stringify({ thread_source: "cache_keepalive" }),
    }
    if (keep.session) headers["x-magpie-session"] = keep.session
    if (keep.protocol === "anthropic") headers["anthropic-version"] = "2023-06-01"
    let status = 0
    let usage = null
    let error = ""
    try {
      const response = await fetchImpl(gateway + keep.path, {
        method: "POST",
        headers,
        body: keep.pingText,
        signal: ctl.signal,
      })
      status = response.status
      const raw = await response.text()
      if (response.ok) {
        try { usage = usageOf(keep.protocol, JSON.parse(raw)) } catch { error = "unreadable reply" }
      } else {
        error = raw.slice(0, 200)
      }
    } catch (e) {
      if (ctl.signal.aborted) error = "aborted"
      else error = String(e?.message || e || "fetch failed")
    }
    keep.ctl = null
    replays.delete(keep.key)
    if (keeps.get(keep.key) !== keep) return
    totals.pings++
    if (usage) {
      totals.cacheRead += usage.cacheRead
      totals.output += usage.output
      keep.cacheRead = usage.cacheRead
    }
    if (error === "aborted") {
      stopKeep(keep.key, "request")
      return
    }
    if (status === 401 || status === 402 || status === 429) {
      stopKeep(keep.key, `http-${status}`)
      return
    }
    const hit = !!usage && usage.cacheRead > 0 && usage.cacheRead * 2 >= usage.prompt
    if (!hit) {
      keep.misses++
      totals.misses++
    } else {
      keep.misses = 0
    }
    logger(`[cache-keepalive] ${keep.provider}/${keep.model} ping ${keep.n}: status ${status}, cache ${usage?.cacheRead ?? 0}/${usage?.prompt ?? 0}`)
    if (keep.misses >= 2) {
      stopKeep(keep.key, "two-misses")
      return
    }
    if (keep.n >= keep.max) {
      stopKeep(keep.key, "max-pings")
      return
    }
    report()
    next(keep, sentAt)
  }

  function schedule(body, ctx, reply) {
    const { provider, model, profile } = providerOfModel(ctx)
    const current = settings()
    if (profile.countsCache === false || profile.keepaliveSeconds <= 0) return
    if (current.providers[profile.id] !== true) return
    const usage = usageOf(ctx.protocol, reply)
    if (!usage || usage.prompt < current.minPromptTokens) return
    const ping = replayBody(body, ctx.protocol)
    const path = replayPath(ctx)
    if (!ping || !path) return
    const pingText = JSON.stringify(ping)
    if (Buffer.byteLength(pingText) > MAX_BODY_BYTES) return
    const { key } = conversationKey(body, ctx)
    const interval = current.intervalOverride > 0
      ? current.intervalOverride
      : keepaliveInterval(profile, model, body, usage, observed(provider, model, profile.id))
    if (interval <= 0) return
    stopKeep(key, "")
    while (keeps.size >= current.maxConversations) stopKeep(keeps.keys().next().value, "capacity")
    const keep = {
      key,
      provider,
      model,
      profileId: profile.id,
      protocol: ctx.protocol,
      session: text(ctx.session),
      path,
      pingText,
      intervalMs: interval * 1000,
      prompt: usage.prompt,
      cacheRead: 0,
      n: 0,
      misses: 0,
      max: current.maxPings,
      timer: null,
      ctl: null,
      lastAt: null,
      nextAt: null,
    }
    keeps.set(key, keep)
    logger(`[cache-keepalive] ${provider}/${model}: next ping in ${interval}s`)
    report()
    next(keep, now())
  }

  function onRequest(body, ctx = {}) {
    const current = settings()
    if (!current.enabled) {
      if (keeps.size) stopAll()
      return undefined
    }
    const { key } = conversationKey(body, ctx)
    if (replays.has(key) && now() - replays.get(key) < 120_000) {
      ctx.state = ctx.state && typeof ctx.state === "object" ? ctx.state : {}
      ctx.state.cacheKeepaliveReplay = true
      return undefined
    }
    stopKeep(key, "")
    return undefined
  }

  function onResponse(reply, ctx = {}) {
    if (ctx.state?.cacheKeepaliveReplay) return
    const current = settings()
    if (!current.enabled) {
      if (keeps.size) stopAll()
      return
    }
    if (ctx.success === false) return
    const body = ctx.request
    if (!body) return
    const { key } = conversationKey(body, ctx)
    if (replays.has(key) && now() - replays.get(key) < 120_000) return
    schedule(body, ctx, reply)
  }

  return { onRequest, onResponse, stopAll, snapshot, stopKeep, _keeps: keeps }
}

// resolveGateway is what a hook hands in from the host's environment.
export function resolveGateway(env = process.env) {
  return gatewayBase(env.MAGPIE_ADDR || env.MAGPIE_GATEWAY || "127.0.0.1:3425")
}
