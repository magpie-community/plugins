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
// OpenAI's events). `speed` goes to voice_settings, kept within the API's
// 0.7–1.2; Eleven v3 and v4 take no speed, so it is left out for them.

const ID = "elevenlabs"
const ORIGIN = "https://api.elevenlabs.io"
const BASE = `${ORIGIN}/v1`
const NPM = "@ai-sdk/openai-compatible"

// A voice id is 20 letters and digits; anything else is a name, matched
// against the account's voices.
const VOICE_ID = /^[A-Za-z0-9]{20}$/

// OpenAI's response_format as ElevenLabs' output_format. ElevenLabs has no
// aac or flac; wav is 24 kHz, not 44.1 (which needs Pro), as pcm already
// is, so every plan can make it.
const FORMATS = {
  mp3: "mp3_44100_128",
  opus: "opus_48000_64",
  wav: "wav_24000",
  pcm: "pcm_24000",
}

// ElevenLabs' API keeps speed within 0.7–1.2 (its help center, "Can I
// change the pace of the voice?"); v3 and v4 take no speed at all.
const SPEED_LEAST = 0.7
const SPEED_MOST = 1.2
const takesSpeed = (model) => !/^eleven_v[34]/.test(model)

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

// AUTH_CODES and QUOTA_CODES are the detail.code values ElevenLabs names
// in a refusal (elevenlabs.io/docs/eleven-api/resources/errors). A 401
// with an authentication code is a dead key; a quota or a permission
// refusal is the account's, and signing in again doesn't fix it.
const AUTH_CODES = new Set(["invalid_api_key", "missing_api_key", "invalid_authorization_header", "unauthorized", "sign_in_required"])
const QUOTA_CODES = new Set(["quota_exceeded", "insufficient_credits", "payment_required"])

// refused says what a vendor refusal means for the sign-in, and whether it
// is the account's credits: "expired" only when ElevenLabs says the key
// itself is invalid; "kept" for a permission refusal, a quota or a rate
// limit. Its body is {"detail": {type, code, message, status}}; a body that
// names neither keeps the sign-in — a 401 is also how ElevenLabs sends
// quota_exceeded, and an account out of credits is not signed out.
//
// `status` is the docs' legacy field, but it is where ElevenLabs names the
// reason when type and code are generic: a key made without a permission
// (models_read, voices_read…) gets 401 authentication_error/unauthorized
// with status "missing_permissions" (#1974), and the key still speaks. So
// a status that names something other than the key keeps the sign-in.
function refused(status, text) {
  let detail
  try {
    detail = JSON.parse(text)?.detail
  } catch {}
  const code = String(detail?.code ?? "").toLowerCase()
  const reason = String(detail?.status ?? "").toLowerCase()
  const type = String(detail?.type ?? "").toLowerCase()
  const quota = status === 402 || QUOTA_CODES.has(code) || QUOTA_CODES.has(reason) || type === "payment_required"
  const named = reason ? AUTH_CODES.has(reason) : AUTH_CODES.has(code) || type === "authentication_error"
  // an sk_ key ElevenLabs doesn't know is a 400 authentication_error
  // invalid_api_key on the live API, not a 401
  const dead = status === 401 || (status === 400 && type === "authentication_error")
  return {
    signIn: dead && !quota && named ? "expired" : "kept",
    quota,
  }
}

// vendorMessage is what a refusal's body says, else its text.
function vendorMessage(text) {
  try {
    const detail = JSON.parse(text)?.detail
    if (typeof detail === "string" && detail.trim()) return detail.trim()
    if (typeof detail?.message === "string" && detail.message.trim()) return detail.message.trim()
  } catch {}
  return String(text ?? "").trim().slice(0, 500)
}

// withSignIn tells magpie what a reply means for the sign-in: the host
// marks an account expired on a 401 unless the reply says otherwise.
function withSignIn(res, signIn) {
  const headers = new Headers(res.headers)
  // fetch hands over a decoded body: the wire's encoding and size no
  // longer apply to what magpie reads
  headers.delete("content-encoding")
  headers.delete("content-length")
  headers.set("x-magpie-sign-in", signIn)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

const fail = (status, message, signIn) => {
  const headers = { "content-type": "application/json" }
  if (signIn) headers["x-magpie-sign-in"] = signIn
  return new Response(JSON.stringify({ error: { message, type: "invalid_request_error" } }), { status, headers })
}

function apiError(status, message, signIn) {
  return Object.assign(new Error(message), { status, signIn })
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
  const res = await fetchImpl(new Request(u, { method: req.method, headers, body, signal: req.signal, redirect: "error" }))
  if (res.ok) return withSignIn(res, "kept")
  const text = await res.text()
  const verdict = refused(res.status, text)
  return new Response(text, {
    status: verdict.quota ? 402 : res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "application/json", "x-magpie-sign-in": verdict.signIn },
  })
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
    return fail(e?.status ?? 502, e?.message ?? String(e), e?.signIn)
  }
  const payload = { text, model_id: model }
  const speed = Number(body?.speed)
  if (takesSpeed(model) && Number.isFinite(speed) && speed > 0) {
    payload.voice_settings = { speed: Math.min(SPEED_MOST, Math.max(SPEED_LEAST, speed)) }
  }
  const url = `${BASE}/text-to-speech/${encodeURIComponent(voice)}?output_format=${format}`
  const res = await fetchImpl(url, {
    method: "POST",
    headers: keyed(key, { "content-type": "application/json", accept: "*/*" }),
    body: JSON.stringify(payload),
    signal: req.signal,
    redirect: "error",
  })
  // the vendor's refusal as it came (its JSON names the field), so magpie
  // shows what ElevenLabs said rather than a status alone; a quota sent
  // as a 401 becomes 402, and only an invalid key marks the sign-in out
  if (res.ok) return withSignIn(res, "kept")
  const said = await res.text()
  const verdict = refused(res.status, said)
  return new Response(said, {
    status: verdict.quota ? 402 : res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "application/json", "x-magpie-sign-in": verdict.signIn },
  })
}

// resolveVoice is the ElevenLabs voice a request reads with: its own id
// when `voice` is one, else a voice of the account with that name, else
// the account's first. OpenAI's voice names (alloy, nova, …) aren't
// ElevenLabs voices, so they, and an empty voice, take the first; pass an
// ElevenLabs id to choose.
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
// changes rarely, and a read-aloud request is a line. GET /v2/voices is
// paginated (page_size at most 100); it is read page by page until
// has_more is false, at most ten pages.
async function accountVoices(fetchImpl, key, signal, voiceCache) {
  const had = voiceCache.get(key)
  if (had && Date.now() - had.at < VOICES_TTL) return had.voices
  const voices = []
  let next = ""
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams({ page_size: "100" })
    if (next) q.set("next_page_token", next)
    let res
    try {
      res = await fetchImpl(`${ORIGIN}/v2/voices?${q}`, {
        headers: keyed(key, { accept: "application/json" }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
        redirect: "error",
      })
    } catch (e) {
      throw apiError(502, `ElevenLabs's voices could not be read: ${e?.message ?? e}`)
    }
    if (!res.ok) {
      const text = await res.text()
      const verdict = refused(res.status, text)
      throw apiError(
        verdict.quota ? 402 : res.status,
        vendorMessage(text) || `ElevenLabs answered HTTP ${res.status} listing its voices`,
        verdict.signIn,
      )
    }
    const body = await res.json().catch(() => null)
    for (const v of Array.isArray(body?.voices) ? body.voices : []) {
      if (typeof v?.voice_id === "string" && v.voice_id) voices.push(v)
    }
    if (!body?.has_more || !body?.next_page_token) break
    next = body.next_page_token
  }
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
      methods: [{ type: "api", label: "ElevenLabs API key (elevenlabs.io → Settings → API keys)", placeholder: "sk_…" }],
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
        if (!res.ok) {
          const text = await res.text()
          const verdict = refused(res.status, text)
          const why = vendorMessage(text) || `HTTP ${res.status}`
          if (verdict.signIn === "expired") {
            throw Object.assign(new Error(`ElevenLabs refused this key: ${why}`), { signIn: "expired" })
          }
          // a permission refusal, a quota or a rate limit keeps the
          // sign-in and the list magpie had; the editor says why
          const perm = /models_read/i.test(why) ? " (give the key the models_read permission at elevenlabs.io → Settings → API keys)" : ""
          throw new Error(verdict.quota ? `ElevenLabs has no credits for this key: ${why}` : `ElevenLabs could not list its models: ${why}${perm}`)
        }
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
export const _internal = { createPlugin, elevenFetch, speech, resolveVoice, modelsOf, refused, vendorMessage, row, bootModels, FORMATS, BASE, ORIGIN, ID }
