// Magpie / OpenCode provider for open-weight models on the user's own Google
// Colab runtime. Official google-colab-cli is the only runtime CLI; each Magpie
// account is one named profile with its own ADC directory. Inference is an
// OpenAI-compatible /v1 on 127.0.0.1, tunneled from llama.cpp, vLLM, Ollama, or
// an already-running colabinet/ColabHive-style server. This is not a Gemini or
// Antigravity path.

import { mkdir } from "node:fs/promises"
import { createCli, colabError } from "./lib/cli.mjs"
import { startAdcLogin, adcLooksPresent } from "./lib/login.mjs"
import { openaiBase, loopbackUrl, sameLoopbackOrigin } from "./lib/loopback.mjs"
import { seedModels, mergeModels, liveIds } from "./lib/models.mjs"
import { createProfile, platformSupported, unsupportedPlatformMessage, validateProfileName } from "./lib/profiles.mjs"
import { ensureEndpoint, parseUsage, DEFAULT_IDLE_MINUTES } from "./lib/session.mjs"

const ID = "colab"
const NPM = "@ai-sdk/openai-compatible"
const PLACEHOLDER_KEY = "colab-local"

function settings(provider = {}, auth = {}) {
  auth ??= {}
  const options = provider.options ?? {}
  return {
    profile: auth.profile || options.profile,
    profilesRoot: auth.profilesRoot || options.profilesRoot || process.env.MAGPIE_COLAB_PROFILES,
    gpu: auth.gpu || options.gpu || process.env.MAGPIE_COLAB_GPU || "T4",
    engine: auth.engine || options.engine || process.env.MAGPIE_COLAB_ENGINE || "auto",
    idleStopMinutes: auth.idleStopMinutes ?? options.idleStopMinutes ?? Number(process.env.MAGPIE_COLAB_IDLE_MINUTES || DEFAULT_IDLE_MINUTES),
    baseURL: auth.baseURL || options.baseURL,
    sessionName: auth.sessionName,
    modelFile: auth.modelFile,
  }
}

function profileOf(auth, provider) {
  const s = settings(provider, auth)
  return createProfile({ name: s.profile || auth.accountId || "default", root: s.profilesRoot })
}

export function createPlugin(deps = {}) {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  const cli = deps.cli ?? createCli(deps)
  let configured = {}
  const endpoints = new Map()

  async function liveModels(baseURL) {
    const res = await fetchImpl(`${baseURL}/models`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    })
    if (!res.ok) return null
    try {
      return liveIds(await res.json())
    } catch {
      return null
    }
  }

  async function endpointFor(auth, provider) {
    const s = settings(provider, auth)
    const profile = profileOf(auth, provider)
    const key = profile.slug
    if (s.engine === "attached" && s.baseURL) {
      const baseURL = openaiBase(s.baseURL)
      endpoints.set(key, baseURL)
      return baseURL
    }
    if (endpoints.has(key)) return endpoints.get(key)
    const record = { ...auth, ...s }
    const baseURL = await ensureEndpoint(cli, profile, record)
    endpoints.set(key, baseURL)
    return baseURL
  }

  return {
    config: async (config) => {
      config.provider ??= {}
      const provider = config.provider[ID] ??= {}
      provider.name ??= "Colab"
      provider.npm ??= NPM
      provider.models = { ...seedModels(), ...(provider.models ?? {}) }
      configured = provider
    },
    provider: {
      id: ID,
      async models(provider, context) {
        const auth = context?.auth
        if (!auth) return provider?.models ?? seedModels()
        try {
          const baseURL = await endpointFor(auth, provider ?? configured)
          const live = await liveModels(baseURL)
          if (!live) return provider?.models ?? seedModels()
          return mergeModels(live, provider?.models ?? {})
        } catch {
          return provider?.models ?? seedModels()
        }
      },
    },
    auth: {
      provider: ID,
      methods: [
        {
          type: "oauth",
          label: "Google Colab CLI (isolated ADC profile)",
          prompts: [
            {
              type: "text",
              key: "profile",
              message: "Profile name (one Magpie account = one Colab profile; each keeps its own ADC)",
              placeholder: "default",
            },
          ],
          async authorize(inputs = {}) {
            if (!platformSupported() && !deps.allowWindows) {
              return { url: "", method: "auto", instructions: unsupportedPlatformMessage(), callback: async () => ({ type: "failed", error: unsupportedPlatformMessage() }) }
            }
            const profile = createProfile({
              name: validateProfileName(inputs.profile),
              root: settings(configured).profilesRoot,
            })
            await mkdir(profile.cloudsdkConfig, { recursive: true, mode: 0o700 })
            if (await adcLooksPresent(profile.adcFile)) {
              const email = await cli.whoami(profile)
              return {
                url: "",
                method: "auto",
                instructions: `Profile ${profile.name} already has ADC at ${profile.cloudsdkConfig}. Magpie will reuse it; two different profile names never share that directory.`,
                callback: async () => ({
                  type: "success",
                  access: "",
                  refresh: "",
                  expires: 0,
                  accountId: email || profile.name,
                  profile: profile.name,
                  cloudsdkConfig: profile.cloudsdkConfig,
                  colabConfig: profile.sessionsFile,
                  authMode: "adc",
                  source: "google-colab-cli",
                  gpu: settings(configured).gpu,
                  engine: settings(configured).engine,
                  idleStopMinutes: settings(configured).idleStopMinutes,
                }),
              }
            }
            const login = await startAdcLogin(cli, profile)
            if (login.error) return { url: "", method: "auto", instructions: login.error, callback: async () => ({ type: "failed", error: login.error }) }
            return {
              url: login.url,
              method: "code",
              instructions: `Approve Google’s consent page, then paste the authorization code. gcloud writes ADC only under ${profile.cloudsdkConfig} (scopes include colaboratory). Magpie then calls official \`colab --auth adc\`. This is the colab-api-multi isolation stack, not a second OAuth client.`,
              async callback(code, opts = {}) {
                const done = await login.finish(code, { signal: opts.signal })
                if (done.error) return { type: "failed", error: done.error }
                const email = await cli.whoami(profile)
                return {
                  type: "success",
                  access: "",
                  refresh: "",
                  expires: 0,
                  accountId: email || profile.name,
                  profile: profile.name,
                  cloudsdkConfig: profile.cloudsdkConfig,
                  colabConfig: profile.sessionsFile,
                  authMode: "adc",
                  source: "google-colab-cli",
                  gpu: settings(configured).gpu,
                  engine: settings(configured).engine,
                  idleStopMinutes: settings(configured).idleStopMinutes,
                }
              },
            }
          },
        },
        {
          type: "oauth",
          label: "Attach a local OpenAI-compatible /v1 (colabinet, ColabHive, Ollama, …)",
          prompts: [
            {
              type: "text",
              key: "profile",
              message: "Profile name for this Magpie account",
              placeholder: "local",
            },
            {
              type: "text",
              key: "baseURL",
              message: "Local base URL (127.0.0.1 / localhost only)",
              placeholder: "http://127.0.0.1:3080/v1",
            },
          ],
          async authorize(inputs = {}) {
            let baseURL
            try {
              baseURL = openaiBase(inputs.baseURL)
            } catch (error) {
              return { url: "", method: "auto", instructions: error.message, callback: async () => ({ type: "failed", error: error.message }) }
            }
            const profile = createProfile({
              name: validateProfileName(inputs.profile, "local"),
              root: settings(configured).profilesRoot,
            })
            return {
              url: "",
              method: "auto",
              instructions: `Magpie will probe ${baseURL}. A non-loopback host is refused.`,
              async callback() {
                try {
                  loopbackUrl(baseURL, { what: "attached endpoint" })
                  const res = await fetchImpl(`${baseURL}/models`, { signal: AbortSignal.timeout(5000), redirect: "error" })
                  if (!res.ok) return { type: "failed", error: `Local endpoint answered HTTP ${res.status}` }
                } catch (error) {
                  return { type: "failed", error: error.message || "could not reach the local /v1" }
                }
                return {
                  type: "success",
                  access: "",
                  refresh: "",
                  expires: 0,
                  accountId: profile.name,
                  profile: profile.name,
                  baseURL,
                  engine: "attached",
                  authMode: "attached",
                  source: "localhost",
                  idleStopMinutes: 0,
                }
              },
            }
          },
        },
      ],
      async loader(getAuth, provider = configured) {
        const auth = await getAuth()
        if (!auth) return {}
        const baseURL = await endpointFor(auth, provider)
        const allowed = new URL(baseURL)
        return {
          baseURL,
          apiKey: PLACEHOLDER_KEY,
          async fetch(input, init) {
            const asked = new Request(input, init)
            if (!sameLoopbackOrigin(asked.url, baseURL)) {
              throw colabError("Refusing to send a Colab inference request outside 127.0.0.1", { status: 403, code: "not_loopback" })
            }
            const url = new URL(asked.url)
            if (!url.pathname.startsWith(allowed.pathname.replace(/\/+$/, ""))) {
              throw colabError("Refusing to send a Colab inference request outside /v1", { status: 403, code: "not_loopback" })
            }
            try {
              return await fetchImpl(asked)
            } catch (error) {
              endpoints.delete(profileOf(auth, provider).slug)
              throw colabError(error.message || "Colab tunnel closed", { status: 409, code: "runtime_gone" })
            }
          },
        }
      },
      async usage(getAuth, provider = configured) {
        const auth = await getAuth()
        if (!auth) return { error: "Colab is not signed in", signIn: "kept", windows: [] }
        if (auth.engine === "attached") {
          return { plan: "Attached local /v1", windows: [], signIn: "kept" }
        }
        try {
          const profile = profileOf(auth, provider)
          const text = await cli.usageText(profile)
          return { ...parseUsage(text), signIn: "kept" }
        } catch (error) {
          return { error: error.message, signIn: "kept", windows: [] }
        }
      },
    },
  }
}

export const ColabAuthPlugin = async (input = {}, pluginOptions = {}) =>
  createPlugin({ ...input, ...pluginOptions, client: input.client })

export const _internal = {
  ID,
  NPM,
  createPlugin,
  settings,
  profileOf,
  seedModels,
  mergeModels,
  DEFAULT_IDLE_MINUTES,
}
