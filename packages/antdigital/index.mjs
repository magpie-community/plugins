// Ant Digital MaaS (蚂蚁数字科技) for OpenCode and magpie.
//
// The service's OpenAI-compatible Chat Completions API lives at
// https://maas-api.antdigital.com/v1. One API key signs every request with
// Bearer auth, and GET /v1/models lists the account's models. That list
// accepts at most 100 rows a page and pages by after_id, using last_id from
// the previous reply until has_more is false.

const ID = "antdigital"
const BASE = "https://maas-api.antdigital.com/v1"
const WEBSITE = "https://maas.antdigital.com/docs"
const KEY_URL = "https://maas.antdigital.com/console/apiKey"
const NPM = "@ai-sdk/openai-compatible"
const PAGE_LIMIT = 100
const MAX_PAGES = 100
const PAGE_TIMEOUT = 15000

const text = (value) => (typeof value === "string" ? value.trim() : "")

function wholePositive(value) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : 0
}

function releaseDate(value) {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text(value))
  return match?.[1] ?? ""
}

// baseOf keeps a provider endpoint the user edited, while the plugin's
// default is filled in when neither config.provider's api nor its
// options.baseURL names one.
function baseOf(provider) {
  const configured = text(provider?.options?.baseURL) || text(provider?.api)
  return (configured || BASE).replace(/\/+$/, "")
}

function modelOf(raw, base = BASE) {
  const id = text(raw?.id)
  if (!id) return null
  const released = releaseDate(raw?.created_at)
  return {
    id,
    providerID: ID,
    name: text(raw?.display_name) || text(raw?.name) || id,
    api: { id, url: base, npm: NPM },
    status: "active",
    headers: {},
    options: {},
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: {
      context: wholePositive(raw?.max_input_tokens),
      output: wholePositive(raw?.max_tokens),
    },
    capabilities: {
      temperature: true,
      toolcall: true,
      input: { text: true },
      output: { text: true },
    },
    variants: {},
    ...(released ? { release_date: released } : {}),
  }
}

function modelsURL(base, after) {
  const url = new URL(`${base}/models`)
  url.searchParams.set("limit", String(PAGE_LIMIT))
  if (after) url.searchParams.set("after_id", after)
  return url
}

async function fetchPage(fetchImpl, apiKey, base, after, signal) {
  const timeout = AbortSignal.timeout(PAGE_TIMEOUT)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout

  let response
  try {
    response = await fetchImpl(modelsURL(base, after), {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      signal: requestSignal,
      redirect: "error",
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`Ant Digital models: ${error?.message ?? error}`, { cause: error })
  }

  const raw = await response.text()
  let body
  let parseError
  try {
    body = raw ? JSON.parse(raw) : {}
  } catch (error) {
    parseError = error
  }

  if (!response.ok) {
    const detail =
      text(body?.error?.message) ||
      text(body?.message) ||
      text(body?.error) ||
      text(body?.detail) ||
      text(raw).slice(0, 300)
    const error = new Error(`Ant Digital models: HTTP ${response.status}${detail ? `: ${detail}` : ""}`)
    error.status = response.status
    if (response.status === 401 || response.status === 403) error.signIn = "expired"
    throw error
  }

  if (parseError) {
    throw new Error(`Ant Digital models: HTTP ${response.status} returned invalid JSON`, { cause: parseError })
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(`Ant Digital models: HTTP ${response.status} returned an invalid response`)
  }
  return body
}

export async function listModels(fetchImpl, apiKey, { base = BASE, signal } = {}) {
  const models = {}
  const seen = new Set()
  let after = ""

  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await fetchPage(fetchImpl, apiKey, base, after, signal)
    if (!Array.isArray(body.data)) {
      throw new Error("Ant Digital models: the response has no model list")
    }

    for (const row of body.data) {
      const model = modelOf(row, base)
      if (model) models[model.id] = model
    }

    if (body.has_more !== true) return models

    const next = text(body.last_id)
    if (!next) throw new Error("Ant Digital models: has_more is true but last_id is empty")
    if (seen.has(next) || next === after) {
      throw new Error("Ant Digital models: pagination did not advance")
    }
    seen.add(next)
    after = next
  }

  throw new Error(`Ant Digital models: pagination exceeded ${MAX_PAGES} pages`)
}

function createPlugin({ fetchImpl = globalThis.fetch } = {}) {
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // Keep what the user configured on the provider, filling only the
      // connection defaults and model source they did not set.
      cfg.provider[ID] = {
        name: "蚂蚁数字科技",
        npm: NPM,
        api: BASE,
        website: WEBSITE,
        models: {},
        ...(cfg.provider[ID] ?? {}),
      }
    },

    auth: {
      provider: ID,
      methods: [
        {
          type: "api",
          label: "Ant Digital MaaS API key",
          labels: { zh: "蚂蚁数字科技 API Key" },
          placeholder: "maas.antdigital.com/console/apiKey",
        },
      ],
      async loader(getAuth, provider) {
        const auth = await getAuth()
        if (auth?.type !== "api" || !auth.key) return {}
        return { baseURL: baseOf(provider), apiKey: auth.key }
      },
    },

    provider: {
      id: ID,
      async models(provider, { auth, signal } = {}) {
        const apiKey = text(auth?.key)
        if (auth?.type !== "api" || !apiKey) return provider?.models ?? {}
        return listModels(fetchImpl, apiKey, { base: baseOf(provider), signal })
      },
    },
  }
}

// The plugin is the only export in opencode.mjs; tests reach the internals
// through this module.
export const AntDigitalPlugin = async () => createPlugin()
export const _internal = {
  createPlugin,
  listModels,
  modelOf,
  baseOf,
  modelsURL,
  wholePositive,
  releaseDate,
  ID,
  BASE,
  WEBSITE,
  KEY_URL,
  PAGE_LIMIT,
  MAX_PAGES,
}
