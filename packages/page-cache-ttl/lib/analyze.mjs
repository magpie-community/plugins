import { providerProfile, publicProfile } from "./providers.mjs"

const DAY_MS = 86_400_000
const CONTINUITY_SHARE = 0.8
const EVIDENCE_LIMIT = 200
// No vendor documents a prompt cache shorter than five minutes. A call
// that misses sooner after a cache hit changed its prompt prefix, or was
// routed to a backend that never held it; it is kept as evidence but does
// not bound retention. The raw minimum stays visible in the group.
const MISS_FLOOR_SECONDS = 300
const SKIP_KINDS = new Set([
  "model_list", "compact", "compaction", "classifier", "routing", "title", "review",
  "guardian", "warmup", "cache_keepalive", "search", "mcp", "vision", "embedding",
  "transcription", "tts", "image", "video",
])
const SKIP_SOURCES = new Set(["probe", "mcp", "search"])

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

function text(value) {
  return typeof value === "string" ? value.trim() : ""
}

function promptOf(row) {
  return num(row.in) + num(row.cache_read) + num(row.cache_write)
}

function confidence(hitSamples, missSamples, sessions, lower, upper) {
  let score = Math.min(60, hitSamples * 12) + Math.min(30, missSamples * 18) + Math.min(10, sessions * 6)
  if (lower > 0 && upper > lower) score -= Math.min(30, Math.round(Math.log2(upper / lower) * 6))
  score = Math.max(0, Math.min(100, score))
  return { score, label: score >= 70 ? "high" : score >= 40 ? "medium" : "low" }
}

function observedOf(group) {
  if (group.profile.countsCache === false && !group.cacheObserved) {
    return {
      status: "not-counted",
      lowerSeconds: null,
      upperSeconds: null,
      hitSamples: 0,
      missSamples: 0,
      sessions: group.streams.size,
      confidence: "low",
      score: 0,
      minHitSeconds: null,
      maxHitSeconds: null,
      minMissSeconds: null,
      maxMissSeconds: null,
    }
  }
  const lowerSeconds = group.hitCount ? group.hitMax : null
  const upperSeconds = group.missCount ? group.missMin : null
  let status = "insufficient"
  if (lowerSeconds !== null && upperSeconds !== null) status = lowerSeconds < upperSeconds ? "range" : "conflict"
  else if (lowerSeconds !== null) status = "lower-bound"
  else if (upperSeconds !== null) status = "upper-bound"
  let trust = confidence(group.hitCount, group.missCount, group.streams.size, lowerSeconds ?? 0, upperSeconds ?? 0)
  if (status === "conflict") trust = { score: Math.min(39, trust.score), label: "low" }
  return {
    status,
    lowerSeconds,
    upperSeconds,
    hitSamples: group.hitCount,
    missSamples: group.missCount,
    sessions: group.streams.size,
    confidence: trust.label,
    score: trust.score,
    minHitSeconds: group.hitCount ? group.hitMin : null,
    maxHitSeconds: group.hitCount ? group.hitMax : null,
    // the raw extrema, including misses too early to bound anything
    minMissSeconds: Number.isFinite(group.rawMissMin) ? group.rawMissMin : null,
    maxMissSeconds: Number.isFinite(group.rawMissMax) ? group.rawMissMax : null,
  }
}

// declaredOf tells the writes whose lifetime the record itself names. A
// split of 1-hour and 5-minute writes is reported by the API; a write with
// no split is the vendor's default only where its billing guarantees one.
// Any other write is counted as unreported rather than guessed.
function declaredOf(group) {
  const writes = group.cacheWrite
  if (writes <= 0) return { declaredTtls: [], unreportedWriteTokens: 0 }
  const oneHour = Math.min(writes, group.cacheWrite1h)
  const declaredTtls = []
  if (oneHour > 0) declaredTtls.push({ ttl: "1h", seconds: 3600, tokens: oneHour, source: "reported" })
  const rest = Math.max(0, writes - oneHour)
  if (rest > 0) {
    if (oneHour > 0 || group.profile.writesTtl === "5m-default") {
      declaredTtls.push({
        ttl: "5m",
        seconds: 300,
        tokens: rest,
        source: group.profile.id === "anthropic" ? "inferred-anthropic-default" : "inferred-default-5m",
      })
    } else {
      return { declaredTtls, unreportedWriteTokens: rest }
    }
  }
  return { declaredTtls, unreportedWriteTokens: 0 }
}

function newGroup(provider, account, model, upstream, profile) {
  return {
    provider,
    account,
    model,
    upstream,
    profile: publicProfile(profile),
    calls: 0,
    promptTokens: 0,
    knownPromptTokens: 0,
    knownCacheRead: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    cacheObserved: false,
    streams: new Map(),
    hitCount: 0,
    hitMin: Infinity,
    hitMax: 0,
    missCount: 0,
    missMin: Infinity,
    missMax: 0,
    rawMissMin: Infinity,
    rawMissMax: 0,
    evidence: [],
  }
}

export function analyzeUsage(input, options = {}) {
  const now = options.now === undefined ? Date.now() : new Date(options.now).getTime()
  const days = Number.isInteger(options.days) && options.days > 0 ? options.days : 30
  const since = now - days * DAY_MS
  const groups = new Map()
  const barriers = new Map()
  const totals = {
    rows: input.length,
    usableRows: 0,
    skippedRows: 0,
    groups: 0,
    hitPairs: 0,
    missPairs: 0,
    unknownCacheRows: 0,
  }

  for (const source of input) {
    const row = source && typeof source === "object" ? source : {}
    const time = Date.parse(text(row.t))
    const provider = text(row.provider)
    const account = text(row.providerAccount)
    const model = text(row.served) || text(row.model)
    const upstream = text(row.upstream)
    const session = text(row.session) || text(row.native_session)
    const subagent = text(row.subagent)
    const parentAgent = text(row.parent_agent)
    const streamId = `${session}\u0000${subagent}\u0000${parentAgent}`
    const prompt = promptOf(row)
    const kind = text(row.kind).toLowerCase()
    const rowSource = text(row.source).toLowerCase()
    const profile = providerProfile(provider, upstream, model)
    const key = `${provider}\u0000${account}\u0000${model}\u0000${upstream}`
    if (Number.isFinite(time) && provider && model && session && (row.compaction === true || kind === "compact" || kind === "compaction")) {
      const barrierKey = `${key}\u0000${streamId}`
      if (!barriers.has(barrierKey)) barriers.set(barrierKey, [])
      barriers.get(barrierKey).push(time)
    }
    const usable = Number.isFinite(time) && time >= since && time <= now
      && provider && model && session && prompt > 0
      && num(row.status) === 200 && row.compaction !== true
      && !SKIP_KINDS.has(kind) && !SKIP_SOURCES.has(rowSource)
    if (!usable) {
      totals.skippedRows++
      continue
    }
    totals.usableRows++
    const cacheSeed = num(row.cache_read) + num(row.cache_write)
    const cacheUnknown = row.cache_unknown === true || (profile.countsCache === false && cacheSeed === 0)
    if (cacheUnknown) totals.unknownCacheRows++
    let group = groups.get(key)
    if (!group) {
      group = newGroup(provider, account, model, upstream, profile)
      groups.set(key, group)
    }
    const normalized = {
      time,
      prompt,
      cacheRead: num(row.cache_read),
      cacheWrite: num(row.cache_write),
      cacheUnknown,
      session,
    }
    group.calls++
    group.promptTokens += prompt
    group.cacheRead += normalized.cacheRead
    group.cacheWrite += normalized.cacheWrite
    group.cacheWrite1h += num(row.cache_write_1h)
    if (!cacheUnknown) {
      group.knownPromptTokens += prompt
      group.knownCacheRead += normalized.cacheRead
    }
    if (normalized.cacheRead + normalized.cacheWrite > 0) group.cacheObserved = true
    if (!group.streams.has(streamId)) group.streams.set(streamId, [])
    group.streams.get(streamId).push(normalized)
  }

  for (const group of groups.values()) {
    let streamNumber = 0
    const groupKey = `${group.provider}\u0000${group.account}\u0000${group.model}\u0000${group.upstream}`
    for (const [streamId, rows] of group.streams) {
      streamNumber++
      rows.sort((a, b) => a.time - b.time)
      const streamBarriers = (barriers.get(`${groupKey}\u0000${streamId}`) || []).sort((a, b) => a - b)
      let barrierAt = 0
      for (let i = 1; i < rows.length; i++) {
        const previous = rows[i - 1]
        const current = rows[i]
        while (barrierAt < streamBarriers.length && streamBarriers[barrierAt] <= previous.time) barrierAt++
        if (barrierAt < streamBarriers.length && streamBarriers[barrierAt] <= current.time) continue
        const gapSeconds = Math.round((current.time - previous.time) / 1000)
        if (gapSeconds <= 0) continue
        if (current.prompt < previous.prompt * CONTINUITY_SHARE) continue
        if (current.cacheUnknown) continue
        let outcome = null
        if (current.cacheRead > 0) {
          outcome = "hit"
          group.hitCount++
          group.hitMin = Math.min(group.hitMin, gapSeconds)
          group.hitMax = Math.max(group.hitMax, gapSeconds)
          totals.hitPairs++
        } else if (previous.cacheRead > 0 || previous.cacheWrite > 0) {
          outcome = "miss"
          group.rawMissMin = Math.min(group.rawMissMin, gapSeconds)
          group.rawMissMax = Math.max(group.rawMissMax, gapSeconds)
          if (gapSeconds >= MISS_FLOOR_SECONDS) {
            group.missCount++
            group.missMin = Math.min(group.missMin, gapSeconds)
            group.missMax = Math.max(group.missMax, gapSeconds)
            totals.missPairs++
          }
        }
        if (!outcome) continue
        group.evidence.push({
          at: new Date(current.time).toISOString(),
          stream: `s${streamNumber}`,
          gapSeconds,
          outcome,
          counted: outcome === "hit" || gapSeconds >= MISS_FLOOR_SECONDS,
          promptTokens: current.prompt,
          cacheRead: current.cacheRead,
          cacheWrite: current.cacheWrite,
        })
        if (group.evidence.length > EVIDENCE_LIMIT) group.evidence.shift()
      }
    }
    group.observed = observedOf(group)
    const declared = declaredOf(group)
    group.declaredTtls = declared.declaredTtls
    group.unreportedWriteTokens = declared.unreportedWriteTokens
    group.hitRate = group.knownPromptTokens > 0 ? group.knownCacheRead / group.knownPromptTokens : 0
    delete group.streams
    delete group.hitCount
    delete group.hitMin
    delete group.hitMax
    delete group.missCount
    delete group.missMin
    delete group.missMax
    delete group.rawMissMin
    delete group.rawMissMax
    delete group.knownPromptTokens
    delete group.knownCacheRead
    delete group.cacheObserved
  }

  const out = [...groups.values()].sort((a, b) => b.calls - a.calls || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
  totals.groups = out.length
  return { generatedAt: new Date(now).toISOString(), days, totals, groups: out }
}

export function filterGroups(groups, filters = {}) {
  const provider = text(filters.provider).toLowerCase()
  const account = text(filters.account).toLowerCase()
  const model = text(filters.model).toLowerCase()
  return groups.filter((group) => (!provider || group.provider.toLowerCase().includes(provider) || (group.upstream || "").toLowerCase().includes(provider))
    && (!account || group.account.toLowerCase().includes(account))
    && (!model || group.model.toLowerCase().includes(model)))
}
