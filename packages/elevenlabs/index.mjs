// ElevenLabs for OpenCode and magpie: text-to-speech models served where
// magpie serves every vendor's, on OpenAI's POST /v1/audio/speech.
//
// ElevenLabs speaks at POST /v1/text-to-speech/{voice_id} with an
// `xi-api-key`, its own body ({text, model_id, voice_settings}) and its
// own voice ids — not OpenAI's route, key header, body or voice names.
// The plugin declares ElevenLabs' TTS models as giving audio and nothing
// else, so magpie keeps them out of every chat list and offers them on
// /v1/audio/speech; its fetch turns each request into ElevenLabs' shape
// and answers with the vendor's audio as it comes (docs:
// https://elevenlabs.io/docs/api-reference/text-to-speech/convert).
//
// The `voice` field takes an ElevenLabs voice id (the 20-character id in
// elevenlabs.io → Voices). OpenAI's voice names (alloy, nova…) have no
// ElevenLabs equivalent, so they, and an empty voice, take the account's
// first voice from GET /v1/voices; a name matching one of the account's
// voices takes that one. `instructions` is OpenAI's and is ignored; a
// `stream_format` of "sse" is refused (ElevenLabs streams audio, not
// OpenAI's events). `speed` goes to voice_settings as OpenAI's does: the
// REST API takes 0.25–4.0 (Eleven v4 doesn't take it at all).

const ID = "elevenlabs"
const BASE = "https://api.elevenlabs.io/v1"
const NPM = "@ai-sdk/openai-compatible"

// A voice id is 20 letters and digits; anything else is a name, matched
// against the account's voices.
const VOICE_ID = /^[A-Za-z0-9]{20}$/

// OpenAI's response_format as ElevenLabs' output_format. ElevenLabs has no
// aac or flac; the rest keep the sample rate OpenAI's clients expect.
const FORMATS = {
  mp3: "mp3_44100_128",
  opus: "opus_48000_64",
  wav: "wav_44100",
  pcm: "pcm_24000",
}

// The models every account serves, as elevenlabs.io/docs/overview/models
// lists them, for a provider before its account's own list is read. The
// list from GET /v1/models replaces these, keeping whichever can do
// text-to-speech for the key at hand.
const BOOT = {
  eleven_v3: { name: "Eleven v3", chars: 5000 },
  eleven_multilingual_v2: { name: "Eleven Multilingual v2", chars: 10000 },
  eleven_flash_v2_5: { name: "Eleven Flash v2.5", chars: 40000 },
  eleven_flash_v2: { name: "Eleven Flash v2", chars: 30000 },
}

const VOICES_TTL = 10 * 60 * 1000

// row is a TTS model as both readers take it: the config hook reads
// `modalities`, the models hook's row is used whole, where `capabilities`
// says audio alone among its outputs — no text, so it is no chat model.
function row(id, name, chars) {
  return {
    id,
    name,
    providerID: ID,
    api: { id, url: BASE, npm: NPM },
    modalities: { input: ["text"], output: ["audio"] },
    capabilities: {
      temperature: false,
      reasoning: false,
      attachment: false,
      toolcall: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: false, image: false, audio: true, video: false, pdf: false },
    },
    limit: { context: 0, output: 0 },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    release_date: "",
    ...(chars ? { tag: `${chars} characters a request` } : {}),
  }
}

function bootModels() {
  return Object.fromEntries(Object.entries(BOOT).map(([id, m]) => [id, row(id, m.name, m.chars)]))
}

const keyed = (key, extra = {}) => ({ "xi-api-key": key, accept: "application/json", ...extra })

const fail = (status, message) =>
  new Response(JSON.stringify({ error: { message, type: "invalid_request_error" } }), {
    status,
    headers: { "content-type": "application/json" },
  })

function apiError(status, message) {
  return Object.assign(new Error(message), { status })
}

// elevenFetch is the loader's fetch: magpie hands it OpenAI-shaped requests
// under BASE. /audio/speech is turned into ElevenLabs' own; anything else
// goes on as it is, signed as ElevenLabs signs its API.
async function elevenFetch(fetchImpl, getAuth, input, init, voiceCache) {
  const req = new Request(input, init)
  const u = new URL(req.url)
  if (u.origin !== new URL(BASE).origin) throw apiError(502, `ElevenLabs' plugin was asked for ${u.origin}, not its own API`)
  const a = await getAuth()
  if (a?.type !== "api" || !a.key) throw apiError(401, "not signed in to ElevenLabs")
  if (u.pathname === "/v1/audio/speech") return speech(fetchImpl, a.key, req, u, voiceCache)
  const headers = new Headers(req.headers)
  headers.delete("authorization")
  headers.set("xi-api-key", a.key)
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : req.body
  return fetchImpl(new Request(u, { method: req.method, headers, body, signal: req.signal, redirect: "error" }))
}

// speech translates OpenAI's /v1/audio/speech body into ElevenLabs' and
// returns the vendor's audio, or the vendor's own error.
async function speech(fetchImpl, key, req, u, voiceCache) {
  let body
  try {
    body = await req.json()
  } catch {
    return fail(400, 'the body is not JSON: /v1/audio/speech takes {"model", "input", "voice"…} as OpenAI\'s does')
  }
  const text = typeof body?.input === "string" ? body.input : ""
  if (!text.trim()) return fail(400, 'name the text: "input" is the words to read aloud')
  if (body?.stream_format === "sse") {
    return fail(400, 'ElevenLabs streams audio, not OpenAI\'s server-sent events: leave "stream_format" off or set it to "audio"')
  }
  const format = FORMATS[String(body?.response_format ?? "mp3").toLowerCase()]
  if (!format) {
    return fail(400, `ElevenLabs does not make ${body.response_format}: ask for mp3, opus, wav or pcm`)
  }
  const model = typeof body?.model === "string" && body.model.trim() ? body.model.trim() : "eleven_multilingual_v2"
  let voice
  try {
    voice = await resolveVoice(fetchImpl, key, body?.voice, req.signal, voiceCache)
  } catch (e) {
    return fail(e?.status ?? 502, e?.message ?? String(e))
  }
  const payload = { text, model_id: model }
  const speed = Number(body?.speed)
  if (Number.isFinite(speed) && speed > 0) payload.voice_settings = { speed }
  const url = `${BASE}/text-to-speech/${encodeURIComponent(voice)}?output_format=${format}`
  const res = await fetchImpl(url, {
    method: "POST",
    headers: keyed(key, { "content-type": "application/json", accept: "*/*" }),
    body: JSON.stringify(payload),
    signal: req.signal,
    redirect: "error",
  })
  if (res.ok) return res
  // the vendor's refusal as it came (its JSON names the field), so magpie
  // shows what ElevenLabs said rather than a status alone
  return new Response(await res.text(), {
    status: res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
  })
}

// resolveVoice is the ElevenLabs voice a request reads with: its own id
// when `voice` is one, else a voice of the account with that name, else
// the account's first. OpenAI's voice names aren't ElevenLabs voices, so
// magpie's own read-aloud names (nova, shimmer, alloy, onyx) take the
// first voice; pass an ElevenLabs id to choose.
async function resolveVoice(fetchImpl, key, requested, signal, voiceCache) {
  if (typeof requested === "string" && VOICE_ID.test(requested)) return requested
  const voices = await accountVoices(fetchImpl, key, signal, voiceCache)
  if (!voices.length) throw apiError(400, "this ElevenLabs account has no voices: add one at elevenlabs.io → Voices, or pass its id as \"voice\"")
  if (typeof requested === "string" && requested.trim()) {
    const name = requested.trim().toLowerCase()
    const hit = voices.find((v) => typeof v.name === "string" && v.name.trim().toLowerCase() === name)
    if (hit) return hit.voice_id
  }
  return voices[0].voice_id
}

// accountVoices lists the voices a key has, kept for VOICES_TTL: the list
// changes rarely, and read-aloud makes a request a line.
async function accountVoices(fetchImpl, key, signal, voiceCache) {
  const had = voiceCache.get(key)
  if (had && Date.now() - had.at < VOICES_TTL) return had.voices
  let res
  try {
    res = await fetchImpl(`${BASE}/voices`, {
      headers: keyed(key, { accept: "application/json" }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      redirect: "error",
    })
  } catch (e) {
    throw apiError(502, `ElevenLabs's voices could not be read: ${e?.message ?? e}`)
  }
  if (res.status === 401 || res.status === 403) throw apiError(401, "ElevenLabs refused this key; sign in again")
  if (!res.ok) throw apiError(502, `ElevenLabs answered HTTP ${res.status} listing its voices`)
  const body = await res.json().catch(() => null)
  const voices = Array.isArray(body?.voices)
    ? body.voices.filter((v) => typeof v?.voice_id === "string" && v.voice_id)
    : []
  voiceCache.set(key, { at: Date.now(), voices })
  return voices
}

// modelsOf is the vendor's GET /v1/models answer as TTS rows: a top-level
// list, each with can_do_text_to_speech, as elevenlabs.io documents.
function modelsOf(list) {
  const out = {}
  for (const m of list) {
    if (!m || typeof m.model_id !== "string" || !m.model_id || m.can_do_text_to_speech !== true) continue
    out[m.model_id] = row(m.model_id, typeof m.name === "string" && m.name ? m.name : m.model_id, m.maximum_text_length_per_request)
  }
  return out
}

function createPlugin({ fetchImpl = globalThis.fetch } = {}) {
  // this plugin's voice lists, by key, so one host's reads don't outlive it
  const voiceCache = new Map()
  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      // ??= keeps a provider the user configured in plugins.json.
      cfg.provider[ID] ??= {
        name: "ElevenLabs",
        npm: NPM,
        api: BASE,
        models: bootModels(),
      }
    },

    auth: {
      provider: ID,
      methods: [{ type: "api", label: "ElevenLabs API key (elevenlabs.io → Profile → API keys)", placeholder: "sk_…" }],
      async loader(getAuth) {
        const a = await getAuth()
        if (a?.type !== "api" || !a.key) return {}
        return {
          baseURL: BASE,
          apiKey: a.key,
          fetch: (input, init) => elevenFetch(fetchImpl, getAuth, input, init, voiceCache),
        }
      },
    },

    provider: {
      id: ID,
      async models(provider, { auth, signal } = {}) {
        if (auth?.type !== "api" || !auth.key) return provider.models
        let res
        try {
          res = await fetchImpl(`${BASE}/models`, {
            headers: keyed(auth.key, { accept: "application/json" }),
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
            redirect: "error",
          })
        } catch {
          // a list that couldn't be asked for keeps the one magpie had
          return provider.models
        }
        if (res.status === 401 || res.status === 403) {
          throw Object.assign(new Error(`ElevenLabs refused this key (HTTP ${res.status}); sign in again`), { signIn: "expired" })
        }
        if (!res.ok) return provider.models
        let body
        try {
          body = await res.json()
        } catch {
          return provider.models
        }
        if (!Array.isArray(body)) return provider.models
        // an empty answer is the account's own list, and replaces the
        // bootstrap rows the way a live catalog does
        return modelsOf(body)
      },
    },
  }
}

// The plugin is the only exported function; magpie calls every exported
// function as a plugin, so tests reach the internals through this object.
export const ElevenLabsPlugin = async () => createPlugin()
export const _internal = { createPlugin, elevenFetch, speech, resolveVoice, modelsOf, row, bootModels, FORMATS, BASE, ID }
