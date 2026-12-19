// droid-models.mjs reads the models droid offers out of droid itself. droid
// has no endpoint that lists models: its registry and its /model picker are
// compiled into the binary, and since droid 1.35.0 the binary holds them as
// Bun bytecode only, with the source left out, so they can't be read with
// strings any more. This script is loaded into droid's own process, before
// droid's code runs, through Bun's preload:
//
//   BUN_OPTIONS="--preload $PWD/droid-models.mjs" ./droid --version > out.json
//
// It finds the chunk built from packages/utils/src/llm/model-registry.ts in
// the binary's module graph, imports it, prints what droid has (the picker in
// its order, and each registry entry the plugin's table needs) as JSON, and
// exits before droid's own code starts. Nothing is sent anywhere and nothing
// is signed in to: run it offline (scripts/droid-check.sh does), in a home of
// its own.
import { readFileSync } from "node:fs"

const TRAILER = "\n---- Bun! ----\n"
const REGISTRY_SOURCE = "packages/utils/src/llm/model-registry.ts"

// modules lists a Bun standalone executable's embedded modules: the graph's
// Offsets sit just before the trailer at the file's end, and each module is
// six (offset, length) string pointers into the graph and four flag bytes.
export function modules(bin) {
  const end = bin.lastIndexOf(Buffer.from(TRAILER))
  if (end < 0) throw new Error("not a Bun standalone executable")
  const off = end - 32
  const graphLen = Number(bin.readBigUInt64LE(off))
  const modsOff = bin.readUInt32LE(off + 8), modsLen = bin.readUInt32LE(off + 12)
  const base = off - graphLen
  const str = (rec, i) => {
    const o = bin.readUInt32LE(rec + i * 8), n = bin.readUInt32LE(rec + i * 8 + 4)
    return bin.subarray(base + o, base + o + n)
  }
  const out = []
  for (let rec = base + modsOff; rec < base + modsOff + modsLen; rec += 52) {
    out.push({ name: str(rec, 0).toString(), sourcemap: str(rec, 2) })
  }
  return out
}

// registryChunk is the module droid's model registry was built into, found
// by the source file its sourcemap names (chunk names differ per platform).
export function registryChunk(bin) {
  const hits = modules(bin).filter((m) => m.name.endsWith(".js") && m.sourcemap.includes(REGISTRY_SOURCE))
  if (hits.length !== 1) throw new Error(`${hits.length} chunks hold ${REGISTRY_SOURCE}`)
  return hits[0].name
}

// call reads a value droid keeps behind a function (contextLimits, ...).
function call(f, ...args) {
  if (typeof f !== "function") return f
  try { return f(...args) } catch { return undefined }
}

// iso is a time droid keeps as a Date, or as its text.
function iso(t) {
  if (t == null) return undefined
  const d = new Date(t)
  return Number.isNaN(d.getTime()) ? String(t) : d.toISOString()
}

// entry is one registry entry, as the plugin's table and its tests read it.
export function entry(e) {
  const limits = call(e.contextLimits) ?? {}
  // apiRequest builds the request's provider options from the turn's
  // effort and session
  const request = call(e.apiRequest, { effort: "high", sessionId: "s", userId: "u" }) ?? {}
  const out = {
    name: e.name,
    provider: e.provider,
    apiModelProvider: e.apiModelProvider,
    apiEndpoint: e.apiEndpoint,
    apiProviders: e.apiProviders,
    input: limits.maxInputTokens,
    output: limits.maxOutputTokens,
    efforts: e.reasoningEffort?.supported,
    // droid takes images unless an entry says images: false
    images: e.images !== false,
    rate: e.cost?.tokenMultiplier,
    // Factory's price offers on it: a discount off the multiplier from a
    // time, to a time or for good
    promotions: e.cost?.promotions?.map((p) => ({ discount: p.discount, from: iso(p.startsAt), to: iso(p.expiresAt) ?? null })),
    baseVariant: e.baseVariant,
    featureFlag: e.featureFlag?.statsigName,
    // terms the user accepts before droid offers the model (high_cost,
    // data_retention); one requirement before droid 1.35, a list since
    optIn: [e.explicitOptInRequirement, ...(e.explicitOptInRequirements ?? [])].filter(Boolean).map((r) => r.kind),
    unreleased: e.unreleased || undefined,
    serviceTier: request.openai?.service_tier,
    // Gemini models droid asks with no temperature, topP or topK
    noSampling: request.gemini?.omitSamplingParameters || undefined,
    billingPool: e.billingPool,
  }
  if (!out.optIn.length) delete out.optIn
  if (!out.promotions?.length) delete out.promotions
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined))
}

// pickerIds flattens the picker's families into ids, variants after their
// generation, in droid's order.
export function pickerIds(families) {
  return families.flatMap((f) => f.generations.flatMap((g) => [g.id, ...(g.variants ?? [])]))
}

if (process.env.BUN_OPTIONS?.includes("droid-models.mjs")) {
  const chunk = registryChunk(readFileSync(process.execPath))
  // The picker is a module-level array the chunk doesn't export; it is
  // walked (for...of) while the chunk loads, which is where it is caught.
  const iterate = Array.prototype[Symbol.iterator]
  const seen = new Set()
  Array.prototype[Symbol.iterator] = function () {
    if (this.length && Array.isArray(this[0]?.generations)) seen.add(this)
    return iterate.call(this)
  }
  let mod
  try { mod = await import(chunk) } finally { Array.prototype[Symbol.iterator] = iterate }
  const registries = Object.values(mod).filter((v) => v && typeof v === "object" && !Array.isArray(v) &&
    Object.values(v).filter((e) => e?.id && e?.cost && typeof e.name === "string").length > 20)
  if (registries.length !== 1) throw new Error(`${registries.length} registries in ${chunk}`)
  if (seen.size !== 1) throw new Error(`${seen.size} pickers in ${chunk}`)
  const registry = registries[0]
  const picker = pickerIds([...seen][0])
  const ids = [...new Set([...picker, ...Object.keys(registry)])]
  const models = Object.fromEntries(ids.filter((id) => registry[id]).map((id) => [id, entry(registry[id])]))
  process.stdout.write(JSON.stringify({ picker, models }, null, 1) + "\n")
  process.exit(0)
}
