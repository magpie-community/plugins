// Qwen Cloud Token Plan: usage read through a console sign-in taken from a
// browser the plugin opens (CDP). Models stay served by the preset API key;
// this plugin adds only the sign-in and the usage windows.
import { homedir } from "node:os"
import { join } from "node:path"
import { readFileSync } from "node:fs"
import { cdpSignIn, accountOptions } from "./src/cdp.mjs"
import { usageWindows, refreshSecToken } from "./src/usage.mjs"
import { handleVideoFetch, videoModels } from "./src/video.mjs"
import { handleAudioFetch, audioModels } from "./src/audio.mjs"

const ID = "qwencloud-plus"
const NAME = "Qwen Token Plan Plus"
// the picture magpie shows for this plugin: an SVG data URI it checks itself
const ICON = `data:image/svg+xml;base64,${readFileSync(new URL("./assets/icon.svg", import.meta.url)).toString("base64")}`
const PROFILE_DIR = join(homedir(), ".local/share/magpie/qwencloud-browser")
const MAAS = "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1"
const ANTHROPIC = "https://token-plan.maas.qwencloudapi.com/apps/anthropic"

// The plan's chat models, declared here so the provider needs no preset key to
// list them (a keyed account serves them through loader).
const CATALOG = {
  "qwen3.7-max": "Qwen3.7-Max",
  "qwen3.7-plus": "Qwen3.7-Plus",
  "qwen3.6-flash": "Qwen3.6-Flash",
  "qwen3.8-max": "Qwen3.8-Max",
  "qwen3.8-flash": "Qwen3.8-Flash",
  "qwen4-max": "Qwen4-Max",
  "glm-5.2": "GLM-5.2",
  "glm-5.3": "GLM-5.3",
  "deepseek-v4-pro": "DeepSeek-V4-Pro",
  "deepseek-v4-pro-0813": "DeepSeek-V4-Pro-0813",
  "deepseek-v4-flash-0731": "DeepSeek-V4-Flash-0731",
  "deepseek-v4.1-flash": "DeepSeek-V4.1-Flash",
  "deepseek-v4.1-flash-1017": "DeepSeek-V4.1-Flash-1017",
  auto: "Auto",
}
const CONTEXTS = { "qwen4-max": 1000000 }

// the plan's image models: generated through the Model Studio endpoint, not
// the OpenAI-compatible one (which answers 404 on this host)
const IMAGE_MODELS = { "qwen-image-3.0-pro": "Qwen-Image-3.0-Pro", "wan2.7-image": "Wan2.7-Image", "wan2.7-image-pro": "Wan2.7-Image-Pro" }
const IMAGE_ENDPOINT = "https://token-plan.maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation"

const catalogModels = (contexts = CONTEXTS) =>
  Object.fromEntries(
    Object.entries(CATALOG).map(([id, name]) => [
      id,
      { name, tool_call: true, reasoning: true, limit: { context: contexts[id] ?? 0, output: 0 }, attachment: id === "wan3.0-video" },
    ]),
  )

// a model that isn't a chat turn: image, audio, video, speech, embeddings
const NOT_CHAT = /(^|[-._])(image|audio|video|asr|tts|realtime|ocr|embed|rerank|vl)([-._]|$)/i

const imageModels = () =>
  Object.fromEntries(
    Object.entries(IMAGE_MODELS).map(([id, name]) => [
      id,
      { name, modalities: { input: ["text"], output: ["image"] }, limit: { context: 0, output: 0 } },
    ]),
  )

// imageRequest turns an OpenAI images request into the Model Studio one and
// its answer back into the OpenAI shape magpie (and agents) expect
async function imageRequest(input, init, key, fetchImpl = fetch) {
  let req = {}
  try {
    req = JSON.parse(typeof init.body === "string" ? init.body : await new Response(init.body).text())
  } catch { /* an unreadable body is refused below */ }
  const model = String(req.model ?? "").split("/").pop()
  const prompt = req.prompt ?? ""
  if (!prompt) return new Response(JSON.stringify({ error: { message: "an image request needs a prompt" } }), { status: 400, headers: { "content-type": "application/json" } })
  const body = JSON.stringify({ model, input: { messages: [{ role: "user", content: [{ text: prompt }] }] } })
  const res = await fetchImpl(IMAGE_ENDPOINT, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body,
  })
  const out = await res.json().catch(() => null)
  const image = (out?.output?.choices?.[0]?.message?.content ?? []).find((c) => c?.type === "image")?.image
  if (!image) {
    return new Response(JSON.stringify(out ?? { error: { message: "the image endpoint gave no image" } }), {
      status: res.ok === false ? res.status : 502,
      headers: { "content-type": "application/json" },
    })
  }
  return new Response(JSON.stringify({ created: Math.floor(Date.now() / 1000), data: [{ url: image }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}
async function fetchModelIds(key, fetchImpl = fetch) {
  const res = await fetchImpl(`${MAAS}/models`, { headers: { Authorization: `Bearer ${key}`, accept: "application/json" } })
  if (res.ok === false) throw new Error(`models list HTTP ${res.status}`)
  const body = await res.json()
  return (body?.data ?? []).map((m) => m?.id).filter(Boolean)
}

export async function QwenCloudPlugin({ client, magpie, fetchImpl = fetch, signInImpl = cdpSignIn } = {}) {
  return {
    auth: {
      provider: ID,
      icon: ICON,
      methods: [
        { type: "oauth", label: "Qwen Cloud console (browser)",
          prompts: [
            { type: "select", key: "account", message: "Which account?", get options() { return accountOptions(PROFILE_DIR) } },
            { type: "text", key: "apiKey", message: "API key (sk-…) — links inference to this account", placeholder: "sk-…" },
          ],
          authorize: (inputs) => ({
            url: "",
            instructions: "Log in to the Qwen Cloud console in the browser that opens.",
            method: "auto",
            callback: async () => {
              try {
                const c = await signInImpl({ storageDir: PROFILE_DIR, account: inputs?.account })
                return { type: "success", provider: ID, refresh: "", ...c, ...(inputs?.apiKey ? { key: inputs.apiKey } : {}), expires: 0 }
              } catch (e) {
                return { type: "failed", error: e.message }
              }
            },
          }) },
      ],
      // the plan's windows, as magpie's built-in shows them. A lapsed cookie
      // marks the sign-in expired so magpie alerts and offers Sign in again.
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !auth.cookie) return { error: "not signed in", signIn: "kept" }
        return usageWindows({ cookie: auth.cookie, secToken: auth.secToken, region: auth.region, account: auth.account }, fetchImpl)
      },
      async refresh(auth) {
        if (auth?.type !== "oauth" || !auth.cookie) return undefined
        try {
          return { ...auth, secToken: await refreshSecToken(auth.cookie, fetchImpl) }
        } catch {
          return undefined
        }
      },
      // an account with an API key serves its own inference; routing over the
      // accounts then knows each one's plan remainder and switches proactively.
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !auth.key) return {}
        const key = auth.key
        return {
          baseURL: MAAS,
          apiKey: key,
          // magpie hands every request for this provider here: images go to
          // the Model Studio endpoint, the rest to the plan's own hosts
          async fetch(input, init = {}) {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
            const path = new URL(url).pathname
            const audio = await handleAudioFetch(input, init, { key, fetchImpl })
            if (audio) return audio
            const video = await handleVideoFetch(input, init, { key, fetchImpl })
            if (video) return video
            if (path.endsWith("/images/generations")) return imageRequest(input, init, key, fetchImpl)
            // everything else goes exactly as magpie built it (it already
            // carries the account's key and the provider's base URL)
            return fetchImpl(input, init)
          },
        }
      },
    },
    provider: {
      id: ID,
      // the vendor's list on top of the declared catalog: a model the vendor
      // adds later shows up without a plugin update; a failed read keeps the
      // catalog (and the catalog still names the models it knows)
      async models(provider, { auth } = {}) {
        const base = provider?.models ?? catalogModels()
        if (!auth?.key) return base
        const ids = await fetchModelIds(auth.key, fetchImpl).catch(() => null)
        if (!ids?.length) return base
        const out = { ...base }
        for (const id of ids) {
          if (out[id] || NOT_CHAT.test(id)) continue
          out[id] = { name: CATALOG[id] ?? id, tool_call: true, reasoning: true, limit: { context: CONTEXTS[id] ?? 0, output: 0 } }
        }
        return out
      },
    },
    async config(config) {
      config.provider ??= {}
      const was = config.provider[ID] ?? {}
      const models = { ...catalogModels(was.contexts), ...imageModels(), ...videoModels(), ...audioModels() }
      for (const id of was.delisted ?? []) delete models[id]
      config.provider[ID] = {
        name: NAME,
        npm: "@ai-sdk/openai-compatible",
        icon: "qwen-color",
        billing: "plan",
        chat: MAAS,
        anthropic: `${ANTHROPIC}`,
        website: "https://docs.qwencloud.com/token-plan/overview",
        keysUrl: "https://home.qwencloud.com/analytics/token-plan/individual",
        ...was,
        models,
      }
    },
  }
}