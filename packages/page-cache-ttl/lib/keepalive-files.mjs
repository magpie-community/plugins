// The keepalive's three small files, all beside usage.jsonl and none with
// a prompt in them:
//   cache-keepalive.json         what the page turned on
//   cache-keepalive-status.json  what the hook is doing (counts, no text)
//   cache-ttl-observed.json      the page's observed ranges, for the hook
//
// Writes go through a temp file and a rename, and reads keep the last good
// value when a file is half-written.

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"

import { normalizeSettings } from "./keepalive.mjs"
import { magpieConfigDir } from "./paths.mjs"

export function keepalivePaths(env = process.env, configDir) {
  const dir = configDir || magpieConfigDir(env)
  return {
    settings: path.join(dir, "cache-keepalive.json"),
    status: path.join(dir, "cache-keepalive-status.json"),
    observed: path.join(dir, "cache-ttl-observed.json"),
  }
}

function readJSON(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return null
  }
}

function atomicWrite(file, value) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temp, JSON.stringify(value))
  renameSync(temp, file)
}

// cachedReader parses a small JSON file at most once a second, and keeps
// the last good value when a read or parse fails.
export function cachedReader(file, parse, now = Date.now) {
  let checked = 0
  let stamp = ""
  let value = null
  return () => {
    const at = now()
    if (at - checked < 1000) return value
    checked = at
    try {
      const info = statSync(file)
      const next = `${info.mtimeMs}:${info.size}`
      if (next === stamp) return value
      const parsed = parse(readJSON(file))
      if (parsed !== null) {
        stamp = next
        value = parsed
      }
    } catch {}
    return value
  }
}

export function readSettings(file) {
  return cachedReader(file, (raw) => (raw && typeof raw === "object" ? normalizeSettings(raw) : null))
}

export function writeSettings(file, settings) {
  atomicWrite(file, normalizeSettings(settings))
}

export function readStatus(file) {
  return cachedReader(file, (raw) => (raw && typeof raw === "object" ? raw : null))
}

export function writeStatus(file, status) {
  atomicWrite(file, status)
}

// writeObserved stores the page's ranges, without accounts or prompts.
// A later summary replaces it whole, so a model that stopped appearing
// stops steering the keepalive.
export function writeObserved(file, groups, generatedAt) {
  const entries = (Array.isArray(groups) ? groups : []).map((group) => ({
    provider: String(group.provider || ""),
    upstream: String(group.upstream || ""),
    model: String(group.model || ""),
    profile: String(group.profile?.id || ""),
    status: String(group.observed?.status || ""),
    lowerSeconds: group.observed?.lowerSeconds ?? null,
    upperSeconds: group.observed?.upperSeconds ?? null,
  }))
  atomicWrite(file, { generatedAt, entries })
}

// observedLookup returns the closest range for a provider/model: the exact
// pair, then the provider, then the vendor family. A range seen through a
// plan (opencode-go/deepseek…) is the one that matters there.
export function observedLookup(file) {
  const reader = cachedReader(file, (raw) => {
    if (!raw || !Array.isArray(raw.entries)) return null
    const exact = new Map()
    const provider = new Map()
    const profile = new Map()
    for (const entry of raw.entries) {
      if (!entry || typeof entry !== "object") continue
      const copy = {
        status: String(entry.status || ""),
        lowerSeconds: Number.isFinite(entry.lowerSeconds) ? entry.lowerSeconds : null,
        upperSeconds: Number.isFinite(entry.upperSeconds) ? entry.upperSeconds : null,
      }
      exact.set(`${entry.provider}\u0000${entry.model}`, copy)
      if (entry.provider) provider.set(entry.provider, copy)
      if (entry.profile) {
        const seen = profile.get(entry.profile)
        if (!seen || (copy.upperSeconds !== null && (seen.upperSeconds === null || copy.upperSeconds < seen.upperSeconds))) {
          profile.set(entry.profile, copy)
        }
      }
    }
    return { exact, provider, profile }
  })
  return (providerId, model, profileId = "") => {
    const data = reader()
    if (!data) return null
    return data.exact.get(`${providerId}\u0000${model}`) || data.provider.get(providerId) || (profileId ? data.profile.get(profileId) : null) || null
  }
}
