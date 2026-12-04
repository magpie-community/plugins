import { describe, expect, test } from "bun:test"
import { ElevenLabsPlugin, _internal } from "./index.mjs"

const { createPlugin, modelsOf, refused, row, bootModels, BASE, ORIGIN, ID, FORMATS } = _internal

const auth = { type: "api", key: "el-key" }

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

const VOICES = [
  { voice_id: "voiceRachel000000000", name: "Rachel" },
  { voice_id: "voiceAdam00000000000", name: "Adam" },
]

// fakeFetch answers ElevenLabs' endpoints from local data and records each
// call: no test reaches the network.
function fakeFetch(calls, overrides = {}) {
  return async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.startsWith(`${ORIGIN}/v2/voices`)) return overrides.voices?.(url) ?? json({ voices: VOICES })
    if (url === `${BASE}/models`) return overrides.models?.() ?? json([])
    if (url.startsWith(`${BASE}/text-to-speech/`)) {
      return overrides.speech?.() ?? new Response("ID3-elevenlabs-mp3", { status: 200, headers: { "content-type": "audio/mpeg" } })
    }
    if (overrides.other) return overrides.other(url)
    return json({ detail: { message: `unexpected ${url}` } }, 404)
  }
}

async function loader(fetchImpl) {
  const plugin = await createPlugin({ fetchImpl })
  return plugin.auth.loader(async () => auth)
}

describe("config and models", () => {
  test("declares ElevenLabs' TTS models as audio alone, so none is a chat model", async () => {
    const plugin = await createPlugin({ fetchImpl: fakeFetch([]) })
    const cfg = {}
    await plugin.config(cfg)
    const p = cfg.provider[ID]
    expect(p.name).toBe("ElevenLabs")
    expect(p.npm).toBe("@ai-sdk/openai-compatible")
    expect(p.api).toBe(BASE)
    for (const id of Object.keys(p.models)) {
      expect(p.models[id].modalities).toEqual({ input: ["text"], output: ["audio"] })
    }
    expect(p.models.eleven_v3.tag).toContain("5000")
  })

  test("keeps a provider the user configured", async () => {
    const plugin = await createPlugin({ fetchImpl: fakeFetch([]) })
    const cfg = { provider: { [ID]: { name: "Mine" } } }
    await plugin.config(cfg)
    expect(cfg.provider[ID].name).toBe("Mine")
    expect(cfg.provider[ID].models).toBeUndefined()
  })

  test("lists the TTS models the key's account can use, and only those", async () => {
    const calls = []
    const fetchImpl = fakeFetch(calls, {
      models: () =>
        json([
          { model_id: "eleven_v3", name: "Eleven v3", can_do_text_to_speech: true, maximum_text_length_per_request: 5000 },
          { model_id: "scribe_v3", name: "Scribe v3", can_do_text_to_speech: false },
          { model_id: "eleven_v4", name: "Eleven v4", can_do_text_to_speech: true, maximum_text_length_per_request: 100000 },
        ]),
    })
    const plugin = await createPlugin({ fetchImpl })
    await plugin.config({})
    const given = { models: { bootstrap: row("bootstrap", "Bootstrap") } }
    const got = await plugin.provider.models(given, { auth })
    expect(Object.keys(got)).toEqual(["eleven_v3", "eleven_v4"])
    expect(got.eleven_v3.capabilities.output).toEqual({ text: false, image: false, audio: true, video: false, pdf: false })
    expect(calls[0].url).toBe(`${BASE}/models`)
    expect(new Headers(calls[0].init.headers).get("xi-api-key")).toBe("el-key")
  })

  test("an empty account list replaces the bootstrap rows", async () => {
    const plugin = await createPlugin({ fetchImpl: fakeFetch([], { models: () => json([]) }) })
    const got = await plugin.provider.models({ models: { bootstrap: row("bootstrap", "Bootstrap") } }, { auth })
    expect(got).toEqual({})
  })

  test("a list that fails says why and leaves the sign-in alone", async () => {
    const plugin = await createPlugin({ fetchImpl: fakeFetch([], { models: () => json({ detail: "busy" }, 500) }) })
    const err = await plugin.provider.models({ models: {} }, { auth }).catch((e) => e)
    expect(err.signIn).toBeUndefined()
    expect(err.message).toContain("could not list")
  })

  test("a refused key marks the sign-in expired", async () => {
    const plugin = await createPlugin({
      fetchImpl: fakeFetch([], { models: () => json({ detail: { type: "authentication_error", code: "invalid_api_key", message: "Invalid API key" } }, 401) }),
    })
    await expect(plugin.provider.models({ models: {} }, { auth })).rejects.toMatchObject({ signIn: "expired" })
  })
})

describe("loader", () => {
  test("takes an API key and gives the base and a fetch", async () => {
    const loaded = await loader(fakeFetch([]))
    expect(loaded.baseURL).toBe(BASE)
    expect(loaded.apiKey).toBe("el-key")
    expect(typeof loaded.fetch).toBe("function")
  })

  test("loads nothing without an API key", async () => {
    const plugin = await createPlugin({ fetchImpl: fakeFetch([]) })
    expect(await plugin.auth.loader(async () => undefined)).toEqual({})
    expect(await plugin.auth.loader(async () => ({ type: "oauth", access: "x" }))).toEqual({})
  })
})

describe("speech", () => {
  test("turns OpenAI's body into ElevenLabs' and returns its audio", async () => {
    const calls = []
    const loaded = await loader(fakeFetch(calls))
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "eleven_multilingual_v2",
        input: "Hello from the magpie.",
        voice: "alloy",
        response_format: "mp3",
        speed: 1.25,
      }),
    })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("ID3-elevenlabs-mp3")
    expect(res.headers.get("content-type")).toBe("audio/mpeg")
    const call = calls.find((c) => c.url.startsWith(`${BASE}/text-to-speech/`))
    expect(call.url).toBe(`${BASE}/text-to-speech/voiceRachel000000000?output_format=mp3_44100_128`)
    expect(JSON.parse(call.init.body)).toEqual({
      text: "Hello from the magpie.",
      model_id: "eleven_multilingual_v2",
      voice_settings: { speed: 1.2 },
    })
    expect(new Headers(call.init.headers).get("xi-api-key")).toBe("el-key")
  })

  test("takes an ElevenLabs voice id as it is and asks for no voice list", async () => {
    const calls = []
    const loaded = await loader(fakeFetch(calls))
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "voiceAdam00000000000", response_format: "pcm" }),
    })
    expect(res.status).toBe(200)
    expect(calls.some((c) => c.url.startsWith(`${ORIGIN}/v2/voices`))).toBe(false)
    const call = calls.find((c) => c.url.startsWith(`${BASE}/text-to-speech/`))
    expect(call.url).toBe(`${BASE}/text-to-speech/voiceAdam00000000000?output_format=pcm_24000`)
  })

  test("takes a voice of the account by its name", async () => {
    const calls = []
    const loaded = await loader(fakeFetch(calls))
    await loaded.fetch(`${BASE}/audio/speech`, { method: "POST", body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "Adam" }) })
    const call = calls.find((c) => c.url.startsWith(`${BASE}/text-to-speech/`))
    expect(call.url).toBe(`${BASE}/text-to-speech/voiceAdam00000000000?output_format=mp3_44100_128`)
  })

  test("an OpenAI voice name takes the account's first voice, and the list is cached", async () => {
    const calls = []
    const loaded = await loader(fakeFetch(calls))
    for (let i = 0; i < 3; i++) {
      await loaded.fetch(`${BASE}/audio/speech`, { method: "POST", body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "nova" }) })
    }
    expect(calls.filter((c) => c.url.startsWith(`${ORIGIN}/v2/voices`)).length).toBe(1)
  })

  test("refuses OpenAI's SSE events", async () => {
    const calls = []
    const loaded = await loader(fakeFetch(calls))
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", stream_format: "sse" }),
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("server-sent events")
    expect(calls.length).toBe(0)
  })

  test("refuses a format ElevenLabs does not make", async () => {
    const loaded = await loader(fakeFetch([]))
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", response_format: "aac" }),
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("mp3, opus, wav or pcm")
  })

  test("a request without input is refused before ElevenLabs is asked", async () => {
    const calls = []
    const loaded = await loader(fakeFetch(calls))
    const res = await loaded.fetch(`${BASE}/audio/speech`, { method: "POST", body: JSON.stringify({ model: "eleven_v3" }) })
    expect(res.status).toBe(400)
    expect(calls.length).toBe(0)
  })

  test("the vendor's refusal comes back as it came", async () => {
    const loaded = await loader(
      fakeFetch([], { speech: () => json({ detail: { status: "invalid_voice", message: "voice not found" } }, 400) }),
    )
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "voiceAdam00000000000" }),
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ detail: { status: "invalid_voice", message: "voice not found" } })
  })

  test("a key the voice list refuses, naming the key, marks the sign-in expired", async () => {
    const loaded = await loader(
      fakeFetch([], { voices: () => json({ detail: { type: "authentication_error", code: "invalid_api_key", message: "Invalid API key" } }, 401) }),
    )
    const res = await loaded.fetch(`${BASE}/audio/speech`, { method: "POST", body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "nova" }) })
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
  })

  test("an account with no voices is told to add one", async () => {
    const loaded = await loader(fakeFetch([], { voices: () => json({ voices: [] }) }))
    const res = await loaded.fetch(`${BASE}/audio/speech`, { method: "POST", body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "nova" }) })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain("no voices")
  })

  test("refuses a destination that is not ElevenLabs", async () => {
    const loaded = await loader(fakeFetch([]))
    await expect(loaded.fetch("https://example.com/v1/audio/speech", { method: "POST", body: "{}" })).rejects.toThrow("not its own API")
  })

  test("formats map OpenAI's response_format to ElevenLabs' output_format", () => {
    expect(FORMATS).toEqual({ mp3: "mp3_44100_128", opus: "opus_48000_64", wav: "wav_24000", pcm: "pcm_24000" })
  })

  test("modelsOf reads the vendor's list and skips what cannot speak", () => {
    const got = modelsOf([
      { model_id: "eleven_v3", name: "Eleven v3", can_do_text_to_speech: true },
      { model_id: "scribe_v3", name: "Scribe v3", can_do_text_to_speech: false },
      { model_id: "music_v2", name: "Music v2" },
    ])
    expect(Object.keys(got)).toEqual(["eleven_v3"])
  })
})

describe("refused", () => {
  test("only a body that names the key expires the sign-in", () => {
    expect(refused(401, '{"detail":{"type":"authentication_error","code":"invalid_api_key","message":"Invalid API key"}}')).toEqual({ signIn: "expired", quota: false })
    expect(refused(401, '{"detail":{"code":"unauthorized"}}')).toEqual({ signIn: "expired", quota: false })
    expect(refused(401, "{}")).toEqual({ signIn: "kept", quota: false })
    expect(refused(401, "not json")).toEqual({ signIn: "kept", quota: false })
  })
  test("a quota is kept and told apart, even as a 401", () => {
    expect(refused(401, '{"detail":{"code":"quota_exceeded","message":"out"}}')).toEqual({ signIn: "kept", quota: true })
    expect(refused(402, '{"detail":{"code":"insufficient_credits"}}')).toEqual({ signIn: "kept", quota: true })
    expect(refused(403, '{"detail":{"code":"insufficient_permissions"}}')).toEqual({ signIn: "kept", quota: false })
  })
})

// ElevenLabs' own answer to GET /v1/models for a key made without the
// models_read permission (#1974): the dead-key type and code, and the real
// reason in the legacy `status`.
const MISSING_MODELS_READ = {
  detail: {
    status: "missing_permissions",
    message: "Missing permission: models_read",
    type: "authentication_error",
    code: "unauthorized",
  },
}

describe("a key missing a permission (#1974)", () => {
  test("refused keeps the sign-in when the status names a missing permission", () => {
    expect(refused(401, JSON.stringify(MISSING_MODELS_READ))).toEqual({ signIn: "kept", quota: false })
    expect(refused(401, '{"detail":{"type":"authentication_error","code":"unauthorized","status":"insufficient_permissions"}}')).toEqual({ signIn: "kept", quota: false })
  })
  test("a status that names the key still expires it", () => {
    expect(refused(401, '{"detail":{"status":"invalid_api_key","message":"Invalid API key"}}')).toEqual({ signIn: "expired", quota: false })
    expect(refused(401, '{"detail":{"type":"authentication_error","code":"unauthorized","status":"invalid_api_key"}}')).toEqual({ signIn: "expired", quota: false })
  })
  test("the models hook keeps the sign-in and says which permission the key lacks", async () => {
    const plugin = await createPlugin({ fetchImpl: fakeFetch([], { models: () => json(MISSING_MODELS_READ, 401) }) })
    const err = await plugin.provider.models({ models: bootModels() }, { auth }).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err.signIn).toBeUndefined()
    expect(err.message).toContain("models_read")
  })
  test("speech and the voice list keep the sign-in on the same refusal", async () => {
    const missing = (perm) => json({ detail: { ...MISSING_MODELS_READ.detail, message: `Missing permission: ${perm}` } }, 401)
    const spoke = await loader(fakeFetch([], { speech: () => missing("text_to_speech") }))
    const res = await spoke.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "voiceAdam00000000000" }),
    })
    expect(res.status).toBe(401)
    expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
    const listed = await loader(fakeFetch([], { voices: () => missing("voices_read") }))
    const res2 = await listed.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "nova" }),
    })
    expect(res2.headers.get("x-magpie-sign-in")).toBe("kept")
    expect(await res2.text()).toContain("voices_read")
  })
})

// ElevenLabs' live answer to an sk_ key it doesn't know: 400, not 401.
const INVALID_SK = {
  detail: {
    type: "authentication_error",
    code: "invalid_api_key",
    message: "API key is invalid.",
    status: "invalid_api_key",
    request_id: "16f08379282a2dba0f92895f0839aad3",
    param: "api_key",
  },
}

describe("a dead key ElevenLabs answers with 400", () => {
  test("refused expires it, and leaves any other 400 alone", () => {
    expect(refused(400, JSON.stringify(INVALID_SK))).toEqual({ signIn: "expired", quota: false })
    expect(refused(400, '{"detail":{"type":"validation_error","code":"invalid_parameters","status":"invalid_parameters","param":"text"}}')).toEqual({ signIn: "kept", quota: false })
    expect(refused(400, '{"detail":{"type":"invalid_request","code":"unauthorized"}}')).toEqual({ signIn: "kept", quota: false })
  })
  test("the models hook marks the sign-in expired", async () => {
    const plugin = await createPlugin({ fetchImpl: fakeFetch([], { models: () => json(INVALID_SK, 400) }) })
    await expect(plugin.provider.models({ models: bootModels() }, { auth })).rejects.toMatchObject({ signIn: "expired" })
  })
  test("speech says the sign-in expired", async () => {
    const loaded = await loader(fakeFetch([], { speech: () => json(INVALID_SK, 400) }))
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "voiceAdam00000000000" }),
    })
    expect(res.status).toBe(400)
    expect(res.headers.get("x-magpie-sign-in")).toBe("expired")
  })
})

describe("refusals and the sign-in", () => {
  test("a 401 quota keeps the sign-in, and the models hook says credits", async () => {
    const plugin = await createPlugin({
      fetchImpl: fakeFetch([], {
        models: () => json({ detail: { type: "payment_required", code: "quota_exceeded", message: "This request exceeds your quota" } }, 401),
      }),
    })
    const err = await plugin.provider.models({ models: {} }, { auth }).catch((e) => e)
    expect(err.signIn).toBeUndefined()
    expect(err.message).toContain("no credits")
  })

  test("a 403 permission refusal keeps the sign-in and the list", async () => {
    const plugin = await createPlugin({
      fetchImpl: fakeFetch([], {
        models: () => json({ detail: { type: "authorization_error", code: "insufficient_permissions", message: "missing models:read" } }, 403),
      }),
    })
    const err = await plugin.provider.models({ models: {} }, { auth }).catch((e) => e)
    expect(err.signIn).toBeUndefined()
    expect(err.message).toContain("could not list")
  })

  test("a quota the vendor sends as 401 becomes 402 and is kept", async () => {
    const loaded = await loader(
      fakeFetch([], { speech: () => json({ detail: { type: "payment_required", code: "quota_exceeded", message: "out of credits" } }, 401) }),
    )
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "voiceAdam00000000000" }),
    })
    expect(res.status).toBe(402)
    expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
  })

  test("a 403 speech refusal is kept", async () => {
    const loaded = await loader(
      fakeFetch([], { speech: () => json({ detail: { type: "authorization_error", code: "model_access_denied", message: "no" } }, 403) }),
    )
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "voiceAdam00000000000" }),
    })
    expect(res.status).toBe(403)
    expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
  })

  test("a successful speech reply is kept, without the wire's encoding", async () => {
    const loaded = await loader(
      fakeFetch([], {
        speech: () =>
          new Response("ID3-elevenlabs-mp3", {
            status: 200,
            headers: { "content-type": "audio/mpeg", "content-encoding": "gzip", "content-length": "16" },
          }),
      }),
    )
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "voiceAdam00000000000" }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
    expect(res.headers.get("content-encoding")).toBeNull()
    expect(res.headers.get("content-length")).toBeNull()
    expect(await res.text()).toBe("ID3-elevenlabs-mp3")
  })

  test("keeps speed within 0.7–1.2 and leaves it out for v3 and v4", async () => {
    const cases = [
      { model: "eleven_multilingual_v2", speed: 0.4, want: 0.7 },
      { model: "eleven_multilingual_v2", speed: 4, want: 1.2 },
      { model: "eleven_v3", speed: 1.25, want: undefined },
      { model: "eleven_v4", speed: 1.25, want: undefined },
    ]
    for (const c of cases) {
      const calls = []
      const loaded = await loader(fakeFetch(calls))
      await loaded.fetch(`${BASE}/audio/speech`, {
        method: "POST",
        body: JSON.stringify({ model: c.model, input: "Hi.", voice: "voiceAdam00000000000", speed: c.speed }),
      })
      const body = JSON.parse(calls.find((x) => x.url.startsWith(`${BASE}/text-to-speech/`)).init.body)
      expect(body.voice_settings).toEqual(c.want === undefined ? undefined : { speed: c.want })
    }
  })

  test("a wav is 24 kHz, which every plan can make", async () => {
    const calls = []
    const loaded = await loader(fakeFetch(calls))
    await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_multilingual_v2", input: "Hi.", voice: "voiceAdam00000000000", response_format: "wav" }),
    })
    const call = calls.find((x) => x.url.startsWith(`${BASE}/text-to-speech/`))
    expect(call.url).toContain("output_format=wav_24000")
  })

  test("a refusal on another route is classified and kept or expired", async () => {
    const cases = [
      { status: 401, body: { detail: { type: "authentication_error", code: "invalid_api_key" } }, signIn: "expired" },
      { status: 403, body: { detail: { type: "authorization_error", code: "insufficient_permissions" } }, signIn: "kept" },
    ]
    for (const c of cases) {
      const loaded = await loader(fakeFetch([], { other: () => json(c.body, c.status) }))
      const res = await loaded.fetch(`${BASE}/user`, { method: "GET" })
      expect(res.status).toBe(c.status)
      expect(res.headers.get("x-magpie-sign-in")).toBe(c.signIn)
    }
  })

  test("a 403 from the voice list stays 403 and keeps the sign-in", async () => {
    const loaded = await loader(
      fakeFetch([], { voices: () => json({ detail: { type: "authorization_error", code: "insufficient_permissions" } }, 403) }),
    )
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_multilingual_v2", input: "Hi.", voice: "nova" }),
    })
    expect(res.status).toBe(403)
    expect(res.headers.get("x-magpie-sign-in")).toBe("kept")
  })

  test("reads every page of /v2/voices", async () => {
    const calls = []
    const loaded = await loader(
      fakeFetch(calls, {
        voices: (url) =>
          url.includes("next_page_token")
            ? json({ voices: [VOICES[1]], has_more: false })
            : json({ voices: [VOICES[0]], has_more: true, next_page_token: "page-2" }),
      }),
    )
    const res = await loaded.fetch(`${BASE}/audio/speech`, {
      method: "POST",
      body: JSON.stringify({ model: "eleven_v3", input: "Hi.", voice: "nova" }),
    })
    expect(res.status).toBe(200)
    const pages = calls.filter((c) => c.url.startsWith(`${ORIGIN}/v2/voices`))
    expect(pages.length).toBe(2)
    expect(pages[1].url).toContain("next_page_token=page-2")
  })
})

test("the plugin function is the package's only exported plugin", async () => {
  const hooks = await ElevenLabsPlugin({})
  expect(hooks.auth.provider).toBe(ID)
  expect(hooks.config).toBeDefined()
})
