// Open Design 中国站 (opendesign.cn), provider "opendesign-cn".
//
// This is the China service, not the international cloud in ./index.mjs: a
// different account system, a different API host and a different model
// catalog. A key from one site is refused by the other (HTTP 401), so this
// provider never touches the international hosts and the international
// provider never selects this ID.
//
// First cut: a pasted China-site API key, the 24 text models its public
// catalog lists, and OpenAI-compatible Chat Completions at
// https://api.opendesign.cn/v1. The China console logs in by mainland
// phone code and has no working device flow for magpie to complete, so a
// key is pasted from https://opendesign.cn/cloud/api-keys. Allowance cards,
// reset cards and the site's image / video / audio / 3D models are not part
// of this provider yet.

import { MODELS_CN } from "./models-cn.mjs"

const ID = "opendesign-cn"
const NAME = "Open Design 中国站"
const LINK = "https://api.opendesign.cn/v1"
const NPM = "@ai-sdk/openai-compatible"
const KINDS = ["text", "image", "audio", "video", "pdf"]

const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : "")
const positive = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0 }
const kinds = (list) => Object.fromEntries(KINDS.map((k) => [k, list.includes(k)]))

// keyOf reads the pasted key of an "api" sign-in (a.key) and, should an
// access token ever be stored, an oauth one. Both a China-site key and a
// token are sent to the China host only — this provider never guesses a
// site from a key.
const keyOf = (a) => text(a?.key) || text(a?.access)

// modelOf turns one seed row (models-cn.mjs) into the shape magpie reads in
// a provider config. variants are the documented reasoning_effort levels;
// the China site lists them per model, and they are not the international
// site's measured levels. An empty list leaves no reasoning toggle.
function modelOf(id, m) {
  const input = Array.isArray(m?.input) ? m.input.filter((x) => typeof x === "string" && x !== "text") : []
  const efforts = Array.isArray(m?.efforts) ? m.efforts.filter((x) => typeof x === "string" && x) : []
  const context = Number(m?.context)
  const output = Number(m?.output)
  const reasoning = efforts.length > 0 || !!m?.reasoning
  const variants = efforts.length ? Object.fromEntries(efforts.map((e) => [e, { reasoningEffort: e }])) : undefined
  return {
    id,
    name: text(m?.name) || id,
    attachment: input.length > 0,
    tool_call: true,
    reasoning,
    ...(variants && { variants }),
    api: { npm: NPM },
    provider: { npm: NPM },
    limit: {
      context: context > 0 ? context : 200_000,
      output: output > 0 ? output : 32_000,
    },
    modalities: { input: ["text", ...input], output: ["text"] },
  }
}

// seed() is what the provider has before anyone has pasted a key.
const seed = () => Object.fromEntries(Object.entries(MODELS_CN).map(([id, m]) => [id, modelOf(id, m)]))

// servedOf is the model as provider.models hands it back (OpenCode's model,
// not the config's): magpie reads thinking from capabilities.reasoning and
// input kinds from capabilities.input.
function servedOf(id, m) {
  const c = modelOf(id, m)
  return {
    id,
    name: c.name,
    api: { id, url: LINK, npm: NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: c.limit,
    capabilities: {
      temperature: true,
      reasoning: c.reasoning,
      attachment: c.attachment,
      toolcall: true,
      input: kinds(c.modalities.input),
      output: kinds(c.modalities.output),
      interleaved: false,
    },
    release_date: "",
    variants: c.variants ?? {},
  }
}

// facts() reads a row of the China site's /v1/models catalog into the seed's
// own shape. The live catalog may carry more than a list of ids (the old
// gateway put limits under metadata and modalities under architecture); the
// seed fills in whatever the row leaves out; the seed's name and documented
// reasoning levels stay the seed's.
function facts(row, seedRow = {}) {
  const meta = row?.metadata ?? {}
  const architecture = row?.architecture ?? {}
  const modalities = row?.modalities ?? {}
  const caps = row?.capabilities
  const capInput = Array.isArray(caps?.input)
    ? caps.input
    : caps?.input && typeof caps.input === "object" ? Object.keys(caps.input).filter((k) => caps.input[k] === true) : []
  const listedInput = Array.isArray(architecture.input_modalities) ? architecture.input_modalities
    : Array.isArray(row?.input_modalities) ? row.input_modalities
    : Array.isArray(modalities.input) ? modalities.input : capInput
  const seedInput = Array.isArray(seedRow?.input) ? seedRow.input : []
  const input = [...new Set([...listedInput, ...seedInput].filter((x) => typeof x === "string" && x !== "text"))]
  const liveReasoning = typeof row?.reasoning === "boolean" ? row.reasoning
    : typeof caps?.reasoning === "boolean" ? caps.reasoning : undefined
  return {
    name: text(seedRow?.name) || text(row?.name) || undefined,
    context: positive(meta.context_limit) || positive(row?.context_length) || positive(row?.context_window) || positive(row?.limit?.context) || positive(seedRow?.context) || undefined,
    output: positive(meta.context_budget) || positive(row?.max_output_tokens) || positive(row?.max_completion_tokens) || positive(row?.limit?.output) || positive(seedRow?.output) || undefined,
    input,
    efforts: seedRow?.efforts,
    reasoning: seedRow?.reasoning ?? liveReasoning,
  }
}

// modelsOf() shapes the China /v1/models catalog as served models. Only the
// 24 text ids this first cut knows are kept: the catalog may also carry the
// site's image, video, audio or 3D models, which this chat-only provider
// cannot serve yet. A successful empty or malformed catalog falls back to
// the caller's previous list, never inventing an empty account.
function modelsOf(catalog) {
  const rows = Array.isArray(catalog?.data) ? catalog.data : Array.isArray(catalog?.models) ? catalog.models : Array.isArray(catalog) ? catalog : null
  if (!rows) return null
  const out = {}
  for (const row of rows) {
    const id = text(row?.id) || text(row?.model)
    if (!id || !MODELS_CN[id]) continue
    out[id] = servedOf(id, facts(row, MODELS_CN[id]))
  }
  return out
}

// readJSON returns null instead of throwing on a body that is not JSON or is
// unreasonably large; models() then falls back as it does for any other
// catalog read it cannot use.
async function readJSON(res) {
  try {
    const body = await res.text()
    if (body.length > 2_000_000) return null
    return JSON.parse(body)
  } catch {
    return null
  }
}

// said() is the vendor's own words for an error, never a key if it echoed
// one back.
function said(body, key) {
  const e = body?.error
  const raw = typeof e === "string" ? e : text(e?.message) || text(body?.message)
  const out = raw ? raw.replaceAll(key, "…") : ""
  return out.slice(0, 300)
}

export const OpenDesignCNAuthPlugin = async () => ({
  config: async (cfg) => {
    cfg.provider ??= {}
    const was = cfg.provider[ID] ?? {}
    cfg.provider[ID] = {
      name: NAME,
      api: LINK,
      ...was,
      npm: NPM,
      models: { ...seed(), ...(was.models ?? {}) },
    }
  },
  provider: {
    id: ID,
    async models(provider, { auth } = {}) {
      const key = keyOf(auth)
      if (!key) return provider.models
      let res
      try {
        res = await fetch(`${LINK}/models`, {
          headers: { accept: "application/json", authorization: `Bearer ${key}` },
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
        })
      } catch {
        return provider.models
      }
      let body = null
      try { body = await readJSON(res) } catch {}
      if (res.status === 401 || res.status === 403) {
        const why = said(body, key) || `unauthorized (HTTP ${res.status})`
        throw Object.assign(new Error(`Open Design 中国站拒绝了这个 API Key（HTTP ${res.status}：${why}）— 请在控制台确认后重新粘贴 · Open Design China refused this API key — paste a China-site key again`), { signIn: "expired" })
      }
      if (!res.ok) return provider.models
      const rows = modelsOf(body)
      return rows && Object.keys(rows).length ? rows : provider.models
    },
  },
  auth: {
    provider: ID,
    loader: async (getAuth) => {
      const a = await getAuth().catch(() => null)
      const key = keyOf(a)
      return key ? { baseURL: LINK, apiKey: key } : {}
    },
    methods: [
      { type: "api", label: "Open Design 中国站 API Key", placeholder: "粘贴中国站 API Key" },
    ],
  },
})

export const _internal = { ID, NAME, LINK, NPM, keyOf, modelOf, servedOf, seed, facts, modelsOf }
