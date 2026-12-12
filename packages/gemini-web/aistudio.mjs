// Google AI Studio as a model provider: the Gemini API's OpenAI-compatible
// endpoint (generativelanguage.googleapis.com/v1beta/openai), with the
// account's own API key. The key is what the subscription's monthly credits
// are drawn against, so a signed-in Google account's credits are spent here
// without a browser per request.

export const ID = "ai-studio"
export const BASE = "https://ai-studio.invalid/v1"
export const API = "https://generativelanguage.googleapis.com/v1beta"

// The models AI Studio's docs name, used only when the account's own list
// can't be read: a failed read says nothing about what the account has, so
// a known model is still offered (the API decides). Limits from
// aistudio.google.com/docs/models (read 2026-12-12).
export const KNOWN = {
  "gemini-4-carbon": { name: "Gemini 4 Carbon", limit: { context: 1048576, output: 65536 } },
  "gemini-4-neon": { name: "Gemini 4 Neon", limit: { context: 1048576, output: 65536 } },
  "gemini-4-hydrogen": { name: "Gemini 4 Hydrogen", limit: { context: 1048576, output: 65536 } },
}

const NOT_CHAT = /embedding|tts|image|live|transcribe|robotics|decision|deep-research|lyria|genie|omni|nano-banana|imagen/

// keyOf is the account's key: AI Studio keys are pasted, so the host hands
// the account's `key` back on every request.
export const keyOf = (auth) => (typeof auth?.key === "string" ? auth.key.trim() : "")

// tableOf turns the API's model list into the table the host shows. Only
// models that generate text are kept: the list also names embedding, TTS,
// image and Live models, which a chat provider can't serve.
export function tableOf(models) {
  const out = {}
  for (const m of Array.isArray(models) ? models : []) {
    const id = String(m?.name ?? "").replace(/^models\//, "")
    if (!id.startsWith("gemini-") || NOT_CHAT.test(id)) continue
    if (Array.isArray(m?.supportedGenerationMethods) && !m.supportedGenerationMethods.includes("generateContent")) continue
    const limit = KNOWN[id]?.limit ?? { context: 1048576, output: 65536 }
    out[id] = { name: String(m?.displayName ?? id), limit }
  }
  return out
}

// models() describes a table for the host: text generation with tools and
// thinking, multimodal input as the Gemini API documents it.
export function models(table) {
  const out = {}
  for (const [id, m] of Object.entries(table))
    out[id] = {
      name: m.name,
      limit: m.limit,
      tool_call: true,
      reasoning: true,
      attachment: true,
      modalities: { input: ["text", "image", "audio", "video", "file"], output: ["text"] },
    }
  return out
}

const json = (status, message, type = "invalid_request_error") =>
  new Response(JSON.stringify({ error: { message, type } }), { status, headers: { "Content-Type": "application/json" } })

// upstream is one call to the account's own API: the key goes in the
// Authorization header Google's OpenAI-compatible endpoint documents. The
// account's list is read with x-goog-api-key, as that API's native models
// endpoint takes it.
export function upstream(fetchImpl, api) {
  return {
    async models(key, signal) {
      const r = await fetchImpl(`${api}/models?pageSize=1000`, { headers: { "x-goog-api-key": key }, signal })
      if (!r.ok) throw new Error(`HTTP ${r.status}：${(await r.text()).slice(0, 300)}`)
      const body = await r.json()
      return tableOf(body?.models)
    },
    async chat(key, body, signal) {
      return await fetchImpl(`${api}/openai/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body,
        signal,
      })
    },
  }
}

export function createAistudio({ fetchImpl = globalThis.fetch, api = API } = {}) {
  const up = upstream(fetchImpl, api)
  const listed = new Map()
  const lists = new Map()
  // a list read once is reused for ten minutes: the dialog and a request
  // for an unknown model can both ask, and neither should hit Google twice
  const TTL = 10 * 60 * 1000
  const tableAt = new Map()

  const listFor = async (key) => {
    let p = lists.get(key)
    if (!p) {
      p = up.models(key, AbortSignal.timeout(20000))
        .then((table) => {
          if (Object.keys(table).length) listed.set(key, table)
          return table
        })
        .finally(() => lists.delete(key))
      lists.set(key, p)
    }
    return p
  }

  return {
    async models(auth) {
      const key = keyOf(auth)
      if (!key) return { table: KNOWN, read: false, why: "这个账号没有 API Key，无法读取模型列表。" }
      const hit = listed.get(key)
      if (hit && Date.now() - (tableAt.get(key) ?? 0) < TTL) return { table: hit, read: true }
      try {
        const table = await listFor(key)
        if (Object.keys(table).length) tableAt.set(key, Date.now())
        return { table: Object.keys(table).length ? table : listed.get(key) ?? KNOWN, read: Object.keys(table).length > 0 }
      } catch (e) {
        return { table: listed.get(key) ?? KNOWN, read: listed.has(key), why: `读取模型列表失败：${String(e?.message ?? e)}` }
      }
    },
    async chat(auth, body, signal) {
      const key = keyOf(auth)
      if (!key) return json(401, "这个 AI Studio 账号没有 API Key，请重新登录并粘贴。", "authentication_error")
      return await up.chat(key, body, signal)
    },
  }
}

export { json }
