// Mistral Vibe: a Le Chat plan's Vibe allowance, through Mistral's own Vibe
// harness over the Agent Client Protocol (vibe-acp).
//
// Mistral counts a Vibe key's use against the plan's Vibe allowance when it
// comes from Vibe itself, and accepts "the use of Mistral harnesses via ACP
// with third-party tools". So this plugin never sends a model request
// with the key: every request is a turn of a vibe-acp it starts with that
// key (relay.mjs), and Vibe makes the model calls as it always does. The
// calls it makes itself are the card's read of billing (usage.mjs) and the
// read of the account's model catalog (fetchCatalog), each as Vibe makes it.
//
// Sign-in is Vibe's own browser sign-in (signin.mjs), or a Vibe key pasted
// from console.mistral.ai. The account's card reads the plan's Vibe month
// as Vibe's CLI does (usage.mjs). Where no vibe-acp is installed, signing
// in installs Mistral's release build into the plugin's folder
// (install.mjs); one installed with `uv tool install mistral-vibe` is
// used first.
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { Bridge } from "./relay.mjs"
import { estimateTokens, jsonError } from "./anthropic.mjs"
import { dataDir, oldVibeError } from "./platform.mjs"
import { ensureVibeAcp, installVibeAcp, noteVibeVersion, resolveVibeAcp, upgradeOwnCopy, VIBE_MANUAL } from "./install.mjs"
import { startSignIn } from "./signin.mjs"
import { readUsage } from "./usage.mjs"

export const PROVIDER_ID = "mistral-vibe"
const PROVIDER_NAME = "Mistral Vibe"
const NPM_ANTHROPIC = "@ai-sdk/anthropic"
const BASE_URL = "vibe://local"
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version || "0.0.0"
  } catch {
    return "0.0.0"
  }
})()

// The models Vibe 3.2.0 offers a Le Chat plan's key before it has the
// account's model catalog: what is listed when nothing better is known.
const KNOWN = {
  "mistral-medium-3.5": { name: "Mistral Medium 3.5", context: 262_144, thinking: ["off", "high"] },
  "mistral-large-4-0": { name: "Mistral Large 4", context: 1_048_576, thinking: ["low", "medium", "high"] },
}
const FALLBACK = Object.entries(KNOWN).map(([id, m]) => ({ id, name: m.name, thinking: m.thinking }))
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]

function vibeHome() {
  return path.join(dataDir(), "home")
}

function offeredFile() {
  return path.join(dataDir(), "models.json")
}

// offered is what the last vibe-acp session offered, {catalog, models}:
// the models, and catalogSig of the catalog the plugin had when it did.
// One kept as a bare list (before 0.1.15) has no catalog of its own.
let offered = null
function readOffered() {
  if (offered) return offered
  try {
    const kept = JSON.parse(fs.readFileSync(offeredFile(), "utf8"))
    const [models, catalog] = Array.isArray(kept) ? [kept, null] : [kept?.models, typeof kept?.catalog === "string" ? kept.catalog : null]
    if (Array.isArray(models) && models.length && models.every((m) => m && typeof m.id === "string")) offered = { catalog, models }
  } catch {}
  return offered
}

// Vibe's model catalog, as vibe-acp keeps it in its VIBE_HOME
// (vibe/core/model_catalog/cache.py, utils/keyed_json_cache.py): one entry
// per account, {stored_at_timestamp, payload: {models: [...]}}. vibe-acp
// downloads it a few seconds after its first session/new, and from then on
// offers its models instead of its two built-in ones; an entry older than
// its TTL is one Vibe doesn't use either.
const CATALOG_TTL_S = 30 * 24 * 60 * 60
let lastCatalog = null // the last list read whole, for a read that fails

// catalogModels is a catalog entry's models as vibe-acp offers them
// (vibe/core/config/layers/model_catalog.py, acp/utils.py): an entry Vibe
// hides (an unknown requirement, another provider), one a plan locks
// (ACP offers no upsell), and one without tool calls are left out.
function catalogModels(payload) {
  const out = []
  for (const e of Array.isArray(payload?.models) ? payload.models : []) {
    if (!e || typeof e.id !== "string" || !e.id || typeof e.label !== "string" || !e.label) continue
    if (e.requires != null) continue
    if (e.provider != null && e.provider !== "mistral") continue
    if (e.capabilities?.function_calling !== true) continue
    const reasoning = Array.isArray(e.parameters?.reasoning) ? e.parameters.reasoning : null
    out.push({
      id: e.id,
      name: e.label,
      thinking: reasoning ? reasoning.map(String).filter((l) => l.trim()).map((l) => (l === "none" ? "off" : l)) : [],
      ...(Number.isInteger(e.max_context_length) && e.max_context_length > 0 ? { context: e.max_context_length } : {}),
      vision: e.capabilities?.vision === true,
      aliases: Array.isArray(e.aliases) ? e.aliases.filter((a) => typeof a === "string" && a) : [],
    })
  }
  return out
}

// The catalog Vibe reads for an account: GET {api_base}/model-catalog
// ?surface=vibe-code with the key as a bearer (vibe/core/model_catalog/
// client.py, _constants.py), on Vibe's default api_base. Vibe asks again
// for a catalog held 10 minutes (MODEL_CATALOG_POLICY's refresh_after_s),
// and gives a fetch 15s (MODEL_CATALOG_FETCH_TIMEOUT_S).
const MISTRAL_API = "https://api.mistral.ai/v1"
const CATALOG_REFRESH_S = 10 * 60
const CATALOG_FETCH_MS = 15_000

function catalogFile() {
  return path.join(vibeHome(), "model_catalog_cache.json")
}

// principalOf is the key a Vibe key's catalog is kept under in Vibe's
// cache (vibe/core/platform_auth/_api_key.py: sha256, 32 hex digits).
export function principalOf(key) {
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, 32)
}

// catalogAge is how long ago, in seconds, the cache in file got key's
// catalog: Infinity for none (or none readable now).
function catalogAge(key, file = catalogFile(), now = Date.now()) {
  try {
    const at = JSON.parse(fs.readFileSync(file, "utf8"))?.[principalOf(key)]?.stored_at_timestamp
    return Number.isInteger(at) ? now / 1000 - at : Infinity
  } catch {
    return Infinity
  }
}

let storing = Promise.resolve()

// fetchCatalog reads key's model catalog from Mistral as Vibe does, and
// keeps it in the plugin's VIBE_HOME where vibe-acp keeps its own
// (keyed_json_cache.py: {stored_at_timestamp, payload}, written whole and
// renamed over): a vibe-acp started next offers the account's models at
// once, and the list has them before any conversation (a fresh sign-in
// listed Vibe's two built-in models until a first conversation had made
// vibe-acp download it, and magpie listed again). Whether it was kept.
export async function fetchCatalog(key, { signal, env = process.env, file = catalogFile(), now = Date.now() } = {}) {
  const base = (env.VIBE_BRIDGE_API || "").trim().replace(/\/+$/, "") || MISTRAL_API
  const timeout = AbortSignal.timeout(CATALOG_FETCH_MS)
  const res = await fetch(`${base}/model-catalog?surface=vibe-code`, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`Mistral answered ${res.status} for its model catalog`)
  let data
  try {
    data = JSON.parse(text)
  } catch {}
  // vibe/core/model_catalog/models.py: anything but {models: [...]} is no
  // catalog, and never written over a good one
  if (!data || typeof data !== "object" || !Array.isArray(data.models)) throw new Error("Mistral's model catalog isn't one")
  const store = async () => {
    let entries = {}
    try {
      entries = JSON.parse(fs.readFileSync(file, "utf8"))
    } catch (error) {
      // one being written by vibe-acp: its other accounts' catalogs aren't
      // written over; this one is listed from vibe-acp's next fetch
      if (error?.code !== "ENOENT") return false
    }
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) return false
    entries[principalOf(key)] = { stored_at_timestamp: Math.floor(now / 1000), payload: { models: data.models } }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(entries))
    fs.renameSync(tmp, file)
    return true
  }
  // two accounts listed at once write the file one after the other
  const kept = storing.then(store, store)
  storing = kept.catch(() => false)
  return kept
}

export function readCatalog(file = path.join(vibeHome(), "model_catalog_cache.json"), now = Date.now()) {
  let entries
  try {
    entries = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    // none yet, or one being written: the last one read stands
    return error?.code === "ENOENT" ? (lastCatalog = null) : lastCatalog
  }
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return lastCatalog
  // every account signed in here, the newest catalog first
  const fresh = Object.values(entries)
    .filter((e) => e && Number.isInteger(e.stored_at_timestamp) && e.stored_at_timestamp > now / 1000 - CATALOG_TTL_S)
    .sort((a, b) => b.stored_at_timestamp - a.stored_at_timestamp)
  const list = []
  for (const e of fresh) for (const m of catalogModels(e.payload)) if (!list.some((x) => x.id === m.id)) list.push(m)
  lastCatalog = list.length ? list : null
  return lastCatalog
}

// catalogSig tells two catalogs (readCatalog's lists) apart by the models
// they have, in any order (two accounts' catalogs are read newest first):
// "" for none.
function catalogSig(list) {
  if (!list?.length) return ""
  const ids = list.map((m) => m.id).sort()
  return createHash("sha256").update(JSON.stringify(ids)).digest("hex").slice(0, 32)
}

// keepOffered keeps the models a session offered, for models() to list,
// with the catalog they were offered against.
function keepOffered(options) {
  const list = options
    .filter((o) => o && typeof o.value === "string" && o.value)
    .map((o) => ({
      id: o.value,
      name: String(o.name || o.value),
      thinking: Array.isArray(o._meta?.thinking_levels) ? o._meta.thinking_levels.map(String) : [],
    }))
  if (!list.length) return
  const next = { catalog: catalogSig(readCatalog()), models: list }
  if (JSON.stringify(next) === JSON.stringify(offered)) return
  offered = next
  try {
    const file = offeredFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next))
    fs.renameSync(tmp, file)
  } catch {}
}

let bridge = null
function theBridge() {
  bridge ??= new Bridge({
    findAcp: (signal) => ensureVibeAcp({ signal }),
    onVersion: noteVibeVersion,
    vibeHome: vibeHome(),
    version: VERSION,
    maxProcs: process.env.VIBE_BRIDGE_MAX_PROCS,
    sessionsPerProc: process.env.VIBE_BRIDGE_SESSIONS_PER_PROC,
    idleMs: process.env.VIBE_BRIDGE_IDLE_MS,
    keepMs: process.env.VIBE_BRIDGE_KEEP_MS,
    toolWaitMs: process.env.VIBE_BRIDGE_TOOL_WAIT_MS,
    catalogWaitMs: process.env.VIBE_BRIDGE_CATALOG_WAIT_MS,
    onOffered: keepOffered,
  })
  return bridge
}

// closeBridge ends every vibe-acp the plugin started (tests, and exit).
export function closeBridge() {
  bridge?.close()
  bridge = null
}
process.once("exit", closeBridge)

function header(input, init, name) {
  const h = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined) ?? {})
  return h.get(name)?.trim() || ""
}

// scopeOf keeps apart two conversations that open the same way: magpie's
// session (not its per-request form) and a subagent's name.
function scopeOf(input, init) {
  const raw = header(input, init, "x-magpie-session")
  const session = /^magpie-[0-9a-f]{24}$/.test(raw) ? "" : raw.slice(0, 128)
  const subagent = header(input, init, "x-magpie-subagent").slice(0, 64)
  return `${session}\n${subagent}`
}

function effortOf(body, said) {
  const norm = (v) => {
    const s = String(v || "").trim().toLowerCase()
    return s === "ultra" ? "max" : EFFORTS.includes(s) ? s : ""
  }
  if (body.thinking?.type === "disabled") return "none"
  return norm(said) || norm(body.output_config?.effort) || norm(body.reasoning_effort) || budgetEffort(body.thinking)
}

// budgetEffort is the effort an Anthropic thinking block asks for when no
// effort was named: its budget_tokens against the common budget ladder
// (1024 and 2048 low, 8192 medium, 16384 high, more than that max), and
// high when it gives no budget or is adaptive. A budget of 0 is no thinking.
function budgetEffort(thinking) {
  if (thinking?.type !== "enabled" && thinking?.type !== "adaptive") return ""
  if (thinking.type === "adaptive") return "high"
  if (thinking.budget_tokens === 0) return "none"
  const n = Number(thinking.budget_tokens)
  if (!(n > 0)) return "high"
  return n <= 2048 ? "low" : n <= 8192 ? "medium" : n <= 16384 ? "high" : "max"
}

async function keyOf(getAuth) {
  let auth = null
  try { auth = typeof getAuth === "function" ? await getAuth() : getAuth } catch {}
  return String(auth?.key || auth?.access || "").trim()
}

async function bodyOf(input, init) {
  const raw = init?.body != null
    ? (typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body))
    : (typeof input?.text === "function" ? await input.text() : "")
  return JSON.parse(raw)
}

// handle answers one request the gateway sends the provider.
export async function handle(input, init = {}, apiKey) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || ""
  let body
  try {
    body = await bodyOf(input, init)
  } catch {
    return jsonError(400, "the request isn't JSON", { noRetry: true })
  }
  if (!body || typeof body !== "object" || !Array.isArray(body.messages)) return jsonError(400, "the request has no messages", { noRetry: true })
  if (/\/count[_-]tokens(?:$|[/?#])/i.test(url)) {
    return new Response(JSON.stringify({ input_tokens: estimateTokens(body) }), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  if (!/\/messages(?:$|[?#])/.test(url)) return jsonError(404, `Mistral Vibe serves Anthropic Messages, not ${new URL(url, BASE_URL).pathname}`, { noRetry: true })
  if (!apiKey) {
    return jsonError(401, "not signed in to Mistral Vibe", { noRetry: true, headers: { "X-Magpie-Sign-In": "expired" } })
  }
  return theBridge().handle(body, {
    apiKey,
    effort: effortOf(body, header(input, init, "x-magpie-effort")),
    scope: scopeOf(input, init),
    signal: init.signal,
  })
}

function modelEntry(m) {
  const known = KNOWN[m.id]
  const levels = m.thinking?.length ? m.thinking : known?.thinking ?? []
  const image = m.vision !== false
  const entry = {
    id: m.id,
    name: m.name || known?.name || m.id,
    npm: NPM_ANTHROPIC,
    limit: { context: m.context ?? known?.context ?? 262_144, output: 32_768 },
    api: { id: m.id, url: BASE_URL, npm: NPM_ANTHROPIC },
    capabilities: { attachment: image, input: { text: true, image }, output: { text: true } },
  }
  if (levels.length) {
    entry.reasoning = true
    entry.capabilities.reasoning = true
    entry.variants = Object.fromEntries(levels.map((l) => [l === "off" ? "none" : l, {}]))
  }
  return entry
}

// modelList is what vibe-acp offers. What a session offered with the
// catalog the plugin has now is vibe-acp's own word, and wins over the
// catalog: a vibe-acp older than 3.2.0 that VIBE_ACP_PATH names (kept as
// asked) reads no catalog and offers only its built-in models, and
// Mistral's experiments (GrowthBook's catalog filter) may hide some of the
// catalog's from an account.
// Listing the catalog there listed six models of which vibe-acp ran none
// ("Unknown model: mistral-large-4-0. Available: mistral-medium-3.5",
// gandli on X). A catalog that changed since, or one that came after the
// session, is listed until a session offers against it (vibe-acp 3.2.0
// offers exactly that catalog's models); with no catalog, what a session
// offered; else the two models Vibe offers before either.
export function modelList() {
  const catalog = readCatalog()
  const said = readOffered()
  let list = catalog ?? said?.models ?? null
  if (said && catalog && said.catalog === catalogSig(catalog)) {
    // a catalog entry gives what the session's options don't say (its
    // window, images), found by its id or an alias vibe-acp offered it as
    list = said.models.map((m) => {
      const e = catalog.find((x) => x.id === m.id) ?? catalog.find((x) => x.aliases?.includes(m.id))
      return e ? { ...e, id: m.id, name: m.name || e.name, thinking: m.thinking.length ? m.thinking : e.thinking } : m
    })
  }
  const out = {}
  for (const m of list ?? FALLBACK) out[m.id] = modelEntry(m)
  if (!list) out[Symbol.for("magpie.fellBack")] = true
  return out
}

// listModels is the models hook's list for the account with key: its
// catalog read first when the plugin's VIBE_HOME has none from the last 10
// minutes, or the user asked for the list again (refresh). A read that
// fails leaves the list as it was, and a list that falls back says why.
export async function listModels(key, { signal, refresh = false, env = process.env } = {}) {
  let known = false
  let why = ""
  if (key) {
    if (refresh || catalogAge(key) >= CATALOG_REFRESH_S) {
      try {
        known = await fetchCatalog(key, { signal, env })
      } catch (error) {
        why = error?.name === "TimeoutError" ? "Mistral's model catalog didn't answer in time" : error?.message || String(error)
      }
    } else {
      known = true
    }
  }
  const out = modelList()
  const fell = Symbol.for("magpie.fellBack")
  // the account's catalog is there with none of its models runnable here:
  // Vibe offers its two built-in ones, as listed (with_remote_models)
  if (out[fell] && known) delete out[fell]
  if (out[fell] && why) out[Symbol.for("magpie.fellBackWhy")] = why
  return out
}

export const MistralVibePlugin = async () => ({
  auth: {
    provider: PROVIDER_ID,
    // Magpie's hook for the CLI a plugin runs through: signing in on a
    // machine without vibe-acp installs Mistral's build of it first.
    // OpenCode ignores it.
    cli: {
      name: "Mistral Vibe",
      manual: VIBE_MANUAL,
      installed: async () => (await resolveVibeAcp()).file !== null,
      install: async ({ signal, progress } = {}) => {
        const found = await resolveVibeAcp()
        if (found.file) return
        if (found.explicit) {
          throw new Error(found.outdated
            ? oldVibeError(found.outdated.version, found.outdated.file, "update it or unset VIBE_ACP_PATH")
            : `VIBE_ACP_PATH (${found.given}) isn't runnable`)
        }
        await installVibeAcp({ signal, progress })
        if (!(await resolveVibeAcp()).file) throw new Error("vibe-acp was installed, but the plugin can't run it")
      },
    },
    // Magpie's usage hook; OpenCode ignores it.
    usage: async (getAuth) => readUsage(await keyOf(getAuth)),
    methods: [
      {
        // Vibe's own browser sign-in: the user signs in on console.mistral.ai
        // in their browser and picks the workspace; the key it makes is the
        // account's.
        type: "oauth",
        label: "Sign in with Mistral",
        labels: { zh: "使用 Mistral 登录", "zh-TW": "使用 Mistral 登入", ja: "Mistral でサインイン", de: "Mit Mistral anmelden" },
        authorize: async () => {
          let s
          try {
            s = await startSignIn()
          } catch (error) {
            return { url: "", instructions: "", method: "auto", callback: async () => ({ type: "failed", error: error.message }) }
          }
          return {
            url: s.url,
            instructions: "",
            method: "auto",
            callback: async () => {
              try {
                return { type: "success", key: await s.wait() }
              } catch (error) {
                return { type: "failed", error: error?.message || String(error) }
              }
            },
          }
        },
      },
      {
        // A Vibe key made on console.mistral.ai (Vibe › API keys).
        type: "api",
        label: "Mistral Vibe key",
        labels: { zh: "Mistral Vibe 密钥", "zh-TW": "Mistral Vibe 金鑰", ja: "Mistral Vibe キー", de: "Mistral-Vibe-Schlüssel" },
        placeholder: "Vibe key from console.mistral.ai",
      },
    ],
    loader: async (getAuth) => {
      // A plugin update that moves VIBE_VERSION: fetch the new copy now.
      upgradeOwnCopy()
      return {
        baseURL: BASE_URL,
        apiKey: "mistral-vibe",
        fetch: async (input, init = {}) => {
          try {
            return await handle(input, init, await keyOf(getAuth))
          } catch (error) {
            return jsonError(502, `Mistral Vibe: ${error?.message || error}`)
          }
        },
      }
    },
  },
  // The provider's name and package, as the plugin's registry row names
  // it; what the user set in their own config is kept.
  config: async (cfg) => {
    cfg.provider ??= {}
    const was = cfg.provider[PROVIDER_ID] ?? {}
    cfg.provider[PROVIDER_ID] = { npm: NPM_ANTHROPIC, ...was, name: was.name || PROVIDER_NAME }
  },
  provider: {
    id: PROVIDER_ID,
    npm: NPM_ANTHROPIC,
    // magpie hands the account's sign-in, and refresh on the user's own
    // Fetch models; OpenCode 2.x the sign-in alone
    models: async (_provider, opts = {}) => listModels(await keyOf(opts?.auth), { signal: opts?.signal, refresh: opts?.refresh === true }),
  },
})

export default { id: PROVIDER_ID, server: MistralVibePlugin }
