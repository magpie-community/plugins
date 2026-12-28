// Magpie-native speech and transcription (#2216): POST /audio/speech is
// synthesize_speech, then get_asset_url and the audio's bytes;
// POST /audio/transcriptions uploads the file through upload_temp_url and
// calls listen_audio. Everything here runs against fakes.
import "./nonet.mjs"
import { beforeEach, expect, test } from "bun:test"
import { MiniMaxCodeAuthPlugin, MiniMaxCodeGlobalAuthPlugin } from "./index.mjs"
import {
  mediaPath, handleMediaFetch, mediaConfigModels, mediaModels, audioMime, sniffAudio, transcriptOf,
  SPEECH_MODEL_ID, TRANSCRIBE_MODEL_ID, _native,
} from "./native.mjs"
import { fakeMiniMax, json } from "./fake.mjs"

const LIST = "/minimax-cloud/api/v1/connectors/connected-tools/list"
const CALL = "/minimax-cloud/api/v1/connectors/tools/call"
const BASE = "https://agent.minimax.cn/mavis/api/v1/llm/v1"
const SPEECH = BASE + "/audio/speech"
const TRANSCRIBE = BASE + "/audio/transcriptions"

const entry = (name, over = {}) => ({
  provider: "matrix",
  provider_tool_name: "mcp_" + name,
  runtime_tool_name: "connector__matrix__" + name,
  description: name + " tool",
  input_schema_json: JSON.stringify({ type: "object" }),
  ...over,
})
const catalog = (tools) => ({ tools, partial: false, provider_failures: [] })
const UPLOAD_SCHEMA = JSON.stringify({
  type: "object",
  properties: { filename: { type: "string" }, mime_type: { type: "string" } },
  required: ["filename", "mime_type"],
})
const TOOLS = catalog([
  entry("synthesize_speech"), entry("get_asset_url"), entry("get_voice_list"),
  entry("upload_temp_url", { input_schema_json: UPLOAD_SCHEMA }), entry("listen_audio"),
])
const VOICES = { system_voice: [
  { voice_id: "male-qn-qingse", voice_name: "青涩青年音色" },
  { voice_id: "female-shaonv", voice_name: "少女音色" },
  { voice_id: "Deep_Voice_Man", voice_name: "Deep Voice Man" },
] }

// tools is a fake Matrix connector: each tool's answer by its short name,
// a value or a function of its arguments; calls records each call.
function tools(answers) {
  const calls = []
  const request = async (site, path, body, opts = {}) => {
    if (path === LIST) return TOOLS
    if (path !== CALL) throw new Error("no fake for " + path)
    const name = body.runtime_tool_name.replace("connector__matrix__", "")
    const args = JSON.parse(body.arguments_json)
    calls.push({ name, args, timeoutMs: opts.timeoutMs, site })
    const a = answers[name]
    if (a === undefined) throw new Error("unexpected call " + name)
    const v = typeof a === "function" ? await a(args) : a
    return { result_json: JSON.stringify(v) }
  }
  return { request, calls, names: () => calls.map((c) => c.name) }
}

async function withFakeFetch(handler, fn) {
  const previous = _native.fetch
  _native.fetch = async (input, init) => handler(new Request(input, init))
  try { return await fn() } finally { _native.fetch = previous }
}

const speech = (t, body, account = "user:1") =>
  handleMediaFetch(SPEECH, { method: "POST", body: JSON.stringify(body) }, { request: t.request, siteId: "minimax-code", account })

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0, 1, 2, 3])
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 1, 2])
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4])

function form(file, fields = {}, { type = "audio/mpeg", name = "clip.mp3" } = {}) {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.append(k, v)
  if (file) f.append("file", new Blob([file], { type }), name)
  return f
}

// multipart is the body magpie's gateway passes on as it came: bytes with
// their multipart Content-Type.
async function multipart(f) {
  const req = new Request("http://127.0.0.1/", { method: "POST", body: f })
  const type = req.headers.get("content-type")
  if (!type?.startsWith("multipart/form-data")) throw new Error("no multipart type: " + type)
  return { body: new Uint8Array(await req.arrayBuffer()), headers: { "content-type": type } }
}

const transcribe = async (t, f) => {
  const m = await multipart(f)
  return handleMediaFetch(TRANSCRIBE, { method: "POST", body: m.body, headers: m.headers }, { request: t.request, siteId: "minimax-code" })
}

const uploadAnswer = { upload_host: "https://upload.example/put", temp_url: "https://temp.example/a.mp3", fields: { policy: "sig" } }

beforeEach(() => _native.voiceLists.clear())

test("mediaPath knows the speech and transcription routes", () => {
  expect(mediaPath(SPEECH)).toEqual({ kind: "audio.speech" })
  expect(mediaPath(TRANSCRIBE)).toEqual({ kind: "audio.transcriptions" })
  expect(mediaPath(BASE + "/audio/translations")).toBeNull()
})

test("the speech and transcription models are listed, and neither is a chat model", () => {
  const conf = mediaConfigModels()
  expect(conf[SPEECH_MODEL_ID].modalities).toEqual({ input: ["text"], output: ["audio"] })
  expect(conf[TRANSCRIBE_MODEL_ID].modalities).toEqual({ input: ["audio"], output: [] })
  // magpie tells a transcription model by its id (catalog.ServesOf)
  expect(TRANSCRIBE_MODEL_ID.toLowerCase()).toContain("transcribe")
  const ms = mediaModels({ llm: "https://agent.minimax.cn" }, { id: "minimax-code" })
  const nothing = { text: false, image: false, audio: false, video: false, pdf: false }
  expect(ms[SPEECH_MODEL_ID].capabilities.output).toEqual({ ...nothing, audio: true })
  expect(ms[SPEECH_MODEL_ID].capabilities.input).toEqual({ ...nothing, text: true })
  expect(ms[TRANSCRIBE_MODEL_ID].capabilities.output).toEqual(nothing)
  expect(ms[TRANSCRIBE_MODEL_ID].capabilities.input).toEqual({ ...nothing, audio: true })
  for (const id of [SPEECH_MODEL_ID, TRANSCRIBE_MODEL_ID]) expect(ms[id].api.npm).toBe("@ai-sdk/openai-compatible")
  // the image and video models say what they said before
  expect(ms["MiniMax-Image"].capabilities.output).toEqual({ ...nothing, image: true })
  expect(ms["MiniMax-Image"].capabilities.input).toEqual({ ...nothing, text: true, image: true })
  expect(ms["MiniMax-H3"].capabilities.output).toEqual({ ...nothing, video: true })
  expect(ms["MiniMax-H3"].api.npm).toBe("@ai-sdk/anthropic")
})

test("both sites list the audio models in their live list", async () => {
  for (const make of [MiniMaxCodeAuthPlugin, MiniMaxCodeGlobalAuthPlugin]) {
    const hooks = await make({ client: {} })
    const conf = { provider: {} }
    await hooks.config(conf)
    const p = Object.values(conf.provider ?? {})[0]
    expect(Object.keys(p.models)).toContain(SPEECH_MODEL_ID)
    expect(Object.keys(p.models)).toContain(TRANSCRIBE_MODEL_ID)
  }
})

test("a speech is synthesize_speech, then get_asset_url, then the audio's bytes with only its type and name", async () => {
  const asked = []
  await withFakeFetch((req) => {
    asked.push(req.url)
    return new Response("ID3audio", {
      headers: {
        "content-type": "audio/mpeg", "content-encoding": "gzip", "content-length": "99",
        "set-cookie": "cdn=1", "x-oss-request-id": "r1", "content-disposition": "attachment; filename=\"s.mp3\"",
      },
    })
  }, async () => {
    const t = tools({
      get_voice_list: VOICES,
      synthesize_speech: { node_id: "n-s", file_name: "speech.mp3" },
      get_asset_url: { download_url: "https://cdn.example/s.mp3" },
    })
    const res = await speech(t, { model: SPEECH_MODEL_ID, input: "你好", voice: "nova", speed: 1.2, response_format: "mp3" })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("ID3audio")
    expect(res.headers.get("content-type")).toBe("audio/mpeg")
    expect(res.headers.get("content-disposition")).toBe("attachment; filename=\"s.mp3\"")
    for (const h of ["set-cookie", "x-oss-request-id", "content-encoding", "content-length"]) expect(res.headers.get(h)).toBeNull()
    expect(t.names()).toEqual(["get_voice_list", "synthesize_speech", "get_asset_url"])
    const synth = t.calls.find((c) => c.name === "synthesize_speech")
    // nova is Lively_Girl first; this account has female-shaonv
    expect(synth.args).toEqual({ text: "你好", speed: 1.2, voice_id: "female-shaonv" })
    expect(synth.timeoutMs).toBe(10 * 60 * 1000)
  })
  expect(asked).toEqual(["https://cdn.example/s.mp3"])
})

test("a speech's type comes from its file name when the CDN says octet-stream", async () => {
  await withFakeFetch(() => new Response("RIFF", { headers: { "content-type": "application/octet-stream" } }), async () => {
    const t = tools({ synthesize_speech: { node_id: "n", file_name: "x.wav" }, get_asset_url: { download_url: "https://cdn.example/x" } })
    const res = await speech(t, { input: "hi" })
    expect(res.headers.get("content-type")).toBe("audio/wav")
    // no voice asked: MiniMax's default, and no list read
    expect(t.names()).toEqual(["synthesize_speech", "get_asset_url"])
    expect(t.calls[0].args).toEqual({ text: "hi" })
  })
})

test("a speech request MiniMax can't serve is a 400 before anything is spent", async () => {
  const t = tools({ get_voice_list: VOICES })
  const cases = [
    [{}, "input is required"],
    [{ input: "  " }, "input is required"],
    [{ input: "hi", response_format: "pcm" }, "mp3 only"],
    [{ input: "hi", response_format: "wav" }, "mp3 only"],
    [{ input: "hi", speed: 3 }, "speed"],
    [{ input: "hi", speed: 0.25 }, "speed"],
    [{ input: "hi", pitch: 1.5 }, "pitch"],
    [{ input: "hi", pitch: 13 }, "pitch"],
    [{ input: "hi", volume: 11 }, "volume"],
    [{ input: "hi", emotion: "bored" }, "emotion"],
    [{ input: "hi", voice: "no-such-voice" }, "isn't one of this account's"],
  ]
  for (const [body, why] of cases) {
    const res = await speech(t, body)
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toContain(why)
  }
  expect(t.names().filter((n) => n !== "get_voice_list")).toEqual([])
  const get = await handleMediaFetch(SPEECH, { method: "GET" }, { request: t.request, siteId: "minimax-code" })
  expect(get.status).toBe(405)
})

test("a voice the account has goes as it is; an OpenAI name with none of its voices goes without one", async () => {
  await withFakeFetch(() => new Response("a", { headers: { "content-type": "audio/mpeg" } }), async () => {
    let list = VOICES
    const t = tools({
      get_voice_list: () => list,
      synthesize_speech: { node_id: "n", file_name: "a.mp3" },
      get_asset_url: { download_url: "https://cdn.example/a" },
    })
    await speech(t, { input: "hi", voice: "male-qn-qingse" })
    await speech(t, { input: "hi", voice_id: "Deep_Voice_Man", voice: "nova" })
    await speech(t, { input: "hi", voice: "coral" })
    // the list is read once for all three
    expect(t.names().filter((n) => n === "get_voice_list")).toHaveLength(1)
    // a voice cloned since: the list is read again, once
    list = { system_voice: VOICES.system_voice, voice_cloning: [{ voice_id: "my-new-clone" }] }
    expect((await speech(t, { input: "hi", voice: "my-new-clone" })).status).toBe(200)
    expect(t.names().filter((n) => n === "get_voice_list")).toHaveLength(2)
    const synths = t.calls.filter((c) => c.name === "synthesize_speech").map((c) => c.args.voice_id)
    expect(synths).toEqual(["male-qn-qingse", "Deep_Voice_Man", undefined, "my-new-clone"])
  })
})

test("a voice list that can't be read leaves the voice to MiniMax", async () => {
  await withFakeFetch(() => new Response("a", { headers: { "content-type": "audio/mpeg" } }), async () => {
    const t = tools({
      get_voice_list: () => { throw new Error("connector down") },
      synthesize_speech: { node_id: "n", file_name: "a.mp3" },
      get_asset_url: { download_url: "https://cdn.example/a" },
    })
    expect((await speech(t, { input: "hi", voice: "my-clone" })).status).toBe(200)
    expect((await speech(t, { input: "hi", voice: "onyx" })).status).toBe(200)
    const synths = t.calls.filter((c) => c.name === "synthesize_speech").map((c) => c.args.voice_id)
    expect(synths).toEqual(["my-clone", "Deep_Voice_Man"])
  })
})

test("each account's voice list is its own", async () => {
  await withFakeFetch(() => new Response("a", { headers: { "content-type": "audio/mpeg" } }), async () => {
    const lists = { a: { voices: [{ voice_id: "clone-a" }] }, b: { voices: [{ voice_id: "clone-b" }] } }
    let who = "a"
    const t = tools({
      get_voice_list: () => lists[who],
      synthesize_speech: { node_id: "n", file_name: "a.mp3" },
      get_asset_url: { download_url: "https://cdn.example/a" },
    })
    expect((await speech(t, { input: "hi", voice: "clone-a" }, "user:a")).status).toBe(200)
    who = "b"
    expect((await speech(t, { input: "hi", voice: "clone-a" }, "user:b")).status).toBe(400)
  })
})

test("a speech asset URL that isn't HTTPS is not fetched", async () => {
  await withFakeFetch(() => { throw new Error("fetched") }, async () => {
    const t = tools({ synthesize_speech: { node_id: "n", file_name: "a.mp3" }, get_asset_url: { download_url: "http://cdn.example/a" } })
    const res = await speech(t, { input: "hi" })
    expect(res.status).toBe(502)
    expect((await res.json()).error.message).toContain("not HTTPS")
  })
})

test("a transcription uploads the file, then asks listen_audio for it", async () => {
  const posted = []
  await withFakeFetch(async (req) => {
    expect(req.url).toBe("https://upload.example/put")
    const f = await req.formData()
    posted.push({ policy: f.get("policy"), file: f.get("file") })
    return new Response("ok")
  }, async () => {
    const t = tools({ upload_temp_url: uploadAnswer, listen_audio: { text: " 你好，世界 " } })
    const res = await transcribe(t, form(MP3, { model: TRANSCRIBE_MODEL_ID }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ text: "你好，世界" })
    expect(t.names()).toEqual(["upload_temp_url", "listen_audio"])
    expect(t.calls[0].args).toEqual({ filename: "clip.mp3", mime_type: "audio/mpeg" })
    // no prompt or language: listen_audio's own default, verbatim
    expect(t.calls[1].args).toEqual({ audio_info: { url: "https://temp.example/a.mp3", mime_type: "audio/mpeg" } })
    expect(t.calls[1].timeoutMs).toBe(10 * 60 * 1000)
    expect(posted).toHaveLength(1)
    expect(posted[0].policy).toBe("sig")
    expect(new Uint8Array(await posted[0].file.arrayBuffer())).toEqual(MP3)
  })
})

test("a browser recording's type is put as MiniMax names it, or read from its bytes", async () => {
  await withFakeFetch(() => new Response("ok"), async () => {
    const t = tools({ upload_temp_url: uploadAnswer, listen_audio: { transcript: "hi" } })
    await transcribe(t, form(WEBM, {}, { type: "video/webm;codecs=opus", name: "rec.webm" }))
    await transcribe(t, form(WAV, {}, { type: "application/octet-stream", name: "blob" }))
    // bytes that say nothing: the browser's word for them, put right. Bun's
    // multipart reader keeps no part's type, so this one comes as FormData.
    await handleMediaFetch(TRANSCRIBE, { method: "POST", body: form(new Uint8Array([1, 2, 3]), {}, { type: "audio/x-m4a", name: "voice" }) }, { request: t.request, siteId: "minimax-code" })
    const listens = t.calls.filter((c) => c.name === "listen_audio").map((c) => c.args.audio_info.mime_type)
    expect(listens).toEqual(["audio/webm", "audio/wav", "audio/mp4"])
    const uploads = t.calls.filter((c) => c.name === "upload_temp_url").map((c) => c.args)
    expect(uploads).toEqual([
      { filename: "rec.webm", mime_type: "audio/webm" },
      { filename: "audio.wav", mime_type: "audio/wav" },
      { filename: "audio.m4a", mime_type: "audio/mp4" },
    ])
  })
})

test("a prompt or a language goes to listen_audio as a hint to a verbatim transcript", async () => {
  await withFakeFetch(() => new Response("ok"), async () => {
    const t = tools({ upload_temp_url: uploadAnswer, listen_audio: { text: "hi" } })
    await transcribe(t, form(MP3, { language: "zh", prompt: "MiniMax, Hailuo" }))
    const prompt = t.calls.find((c) => c.name === "listen_audio").args.audio_info.prompt
    expect(prompt).toContain("verbatim")
    expect(prompt).toContain("zh")
    expect(prompt).toContain("MiniMax, Hailuo")
    expect(prompt.toLowerCase()).not.toContain("magpie")
  })
})

test("response_format text and verbose_json are answered; srt and vtt are a 400", async () => {
  await withFakeFetch(() => new Response("ok"), async () => {
    const t = tools({
      upload_temp_url: uploadAnswer,
      listen_audio: { text: "hello", language: "en", duration: 2.5, segments: [{ start: 0, end: 2.5, text: "hello" }] },
    })
    const text = await transcribe(t, form(MP3, { response_format: "text" }))
    expect(text.headers.get("content-type")).toContain("text/plain")
    expect(await text.text()).toBe("hello")
    const verbose = await transcribe(t, form(MP3, { response_format: "verbose_json" }))
    expect(await verbose.json()).toEqual({
      task: "transcribe", language: "en", duration: 2.5, text: "hello",
      segments: [{ id: 0, start: 0, end: 2.5, text: "hello" }],
    })
    const before = t.calls.length
    for (const format of ["srt", "vtt"]) {
      const res = await transcribe(t, form(MP3, { response_format: format }))
      expect(res.status).toBe(400)
    }
    expect(t.calls.length).toBe(before)
  })
})

test("a transcription of nothing, of a non-audio file or of an http URL is a 400; over 64 MB a 413", async () => {
  await withFakeFetch(() => { throw new Error("uploaded") }, async () => {
    const t = tools({})
    expect((await transcribe(t, form(null))).status).toBe(400)
    expect((await transcribe(t, form(new Uint8Array(0)))).status).toBe(400)
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect((await transcribe(t, form(png, {}, { type: "image/png", name: "a.png" }))).status).toBe(400)
    expect((await transcribe(t, form(null, { audio_url: "http://example.com/a.mp3" }))).status).toBe(400)
    expect((await transcribe(t, form(null, { audio_url: "file:///etc/passwd" }))).status).toBe(400)
    const big = new Uint8Array(_native.MAX_UPLOAD + 1)
    big.set(MP3)
    const res = await handleMediaFetch(TRANSCRIBE, { method: "POST", body: form(big) }, { request: t.request, siteId: "minimax-code" })
    expect(res.status).toBe(413)
    expect(t.calls).toEqual([])
  })
})

test("an https audio_url goes to listen_audio as it is; a data: URL is uploaded", async () => {
  const uploads = []
  await withFakeFetch(async (req) => { uploads.push(req.url); return new Response("ok") }, async () => {
    const t = tools({ upload_temp_url: uploadAnswer, listen_audio: { result: { text: "ok" } } })
    const one = await handleMediaFetch(TRANSCRIBE, {
      method: "POST", body: JSON.stringify({ audio_url: "https://media.example/a.wav", mime_type: "audio/x-wav" }),
    }, { request: t.request, siteId: "minimax-code" })
    expect(await one.json()).toEqual({ text: "ok" })
    expect(t.calls[0]).toMatchObject({ name: "listen_audio", args: { audio_info: { url: "https://media.example/a.wav", mime_type: "audio/wav" } } })
    expect(uploads).toEqual([])
    const data = "data:audio/mpeg;base64," + Buffer.from(MP3).toString("base64")
    const two = await handleMediaFetch(TRANSCRIBE, { method: "POST", body: JSON.stringify({ audio_url: data }) }, { request: t.request, siteId: "minimax-code" })
    expect(two.status).toBe(200)
    expect(t.names()).toEqual(["listen_audio", "upload_temp_url", "listen_audio"])
    expect(uploads).toEqual(["https://upload.example/put"])
  })
})

test("listen_audio with no transcript is a 502, not an empty text", async () => {
  await withFakeFetch(() => new Response("ok"), async () => {
    const t = tools({ upload_temp_url: uploadAnswer, listen_audio: { node_id: "x" } })
    const res = await transcribe(t, form(MP3))
    expect(res.status).toBe(502)
  })
})

test("a call that runs out of its time is a 504", async () => {
  const t = {
    request: async () => { throw new DOMException("The operation timed out.", "TimeoutError") },
  }
  const res = await speech(t, { input: "hi" })
  expect(res.status).toBe(504)
})

test("audio types: browser names put right, and sniffed from bytes or the name", () => {
  expect(audioMime("video/webm;codecs=opus")).toBe("audio/webm")
  expect(audioMime("audio/x-wav")).toBe("audio/wav")
  expect(audioMime("audio/mp3")).toBe("audio/mpeg")
  expect(audioMime("audio/x-m4a")).toBe("audio/mp4")
  expect(audioMime("application/octet-stream")).toBe("")
  expect(sniffAudio(MP3)).toBe("audio/mpeg")
  expect(sniffAudio(new Uint8Array([0xff, 0xfb, 0x90, 0]))).toBe("audio/mpeg")
  expect(sniffAudio(new Uint8Array([0xff, 0xf1, 0x50, 0]))).toBe("audio/aac")
  expect(sniffAudio(WAV)).toBe("audio/wav")
  expect(sniffAudio(WEBM)).toBe("audio/webm")
  expect(sniffAudio(new Uint8Array([0x4f, 0x67, 0x67, 0x53]))).toBe("audio/ogg")
  expect(sniffAudio(new Uint8Array([0x66, 0x4c, 0x61, 0x43]))).toBe("audio/flac")
  expect(sniffAudio(new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]))).toBe("audio/mp4")
  expect(sniffAudio(new Uint8Array([1, 2, 3]), "x.m4a")).toBe("audio/mp4")
  expect(sniffAudio(new Uint8Array([1, 2, 3]), "x.txt")).toBe("")
})

test("transcriptOf reads the shapes listen_audio may answer", () => {
  expect(transcriptOf("hi ")).toEqual({ text: "hi" })
  expect(transcriptOf({ transcription: "a" })).toEqual({ text: "a" })
  expect(transcriptOf({ data: { content: "b" } })).toEqual({ text: "b" })
  expect(transcriptOf({ result: { text: "c" } })).toEqual({ text: "c" })
  expect(transcriptOf({ text: "" })).toEqual({ text: "" })
  expect(transcriptOf({ node_id: "n" })).toEqual({})
  expect(transcriptOf(null)).toEqual({})
})

test("through the loader, speech is answered without the chat API and a 401 is renewed per call", async () => {
  let f
  try {
    f = fakeMiniMax()
    let synths = 0
    f.route("POST /oauth2/token", () => json({ access_token: "tok-2", refresh_token: "r2", expires_in: 3600 }))
    f.route("POST " + LIST, () => json(TOOLS))
    f.route("POST " + CALL, (r) => {
      const name = r.json.runtime_tool_name.replace("connector__matrix__", "")
      if (name === "get_voice_list") return json({ result_json: JSON.stringify({ voices: [{ voice_id: "my-clone" }] }) })
      if (name === "synthesize_speech") {
        synths++
        expect(JSON.parse(r.json.arguments_json).voice_id).toBe("my-clone")
        return json({ result_json: JSON.stringify({ node_id: "n", file_name: "a.mp3" }) })
      }
      if (name === "get_asset_url") {
        if (r.headers.get("authorization") === "Bearer tok") return json({ error: "expired" }, 401)
        return json({ result_json: JSON.stringify({ download_url: "https://cdn.example/a.mp3" }) })
      }
      return json({ error: "unexpected " + name }, 500)
    })
    const hooks = await MiniMaxCodeAuthPlugin({ client: { auth: { set: async () => true } } })
    const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000, realUserID: "u1" }
    const out = await hooks.auth.loader(async () => auth)
    await withFakeFetch(() => new Response("ID3", { headers: { "content-type": "audio/mpeg" } }), async () => {
      const res = await out.fetch(f.origin + "/mavis/api/v1/llm/v1/audio/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: SPEECH_MODEL_ID, input: "hi", voice: "my-clone", response_format: "mp3" }),
      })
      expect(res.status).toBe(200)
      expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
      expect(await res.text()).toBe("ID3")
    })
    expect(synths).toBe(1)
    expect(f.seen.some((s) => s.path.endsWith("/messages"))).toBe(false)
    // the voice list is kept by the account's MiniMax user id
    expect([..._native.voiceLists.keys()]).toEqual(["minimax-code\nuser:u1"])
  } finally {
    f?.close()
  }
})

test("through the loader, a multipart transcription reaches listen_audio", async () => {
  let f
  try {
    f = fakeMiniMax()
    f.route("POST " + LIST, () => json(TOOLS))
    f.route("POST " + CALL, (r) => {
      const name = r.json.runtime_tool_name.replace("connector__matrix__", "")
      if (name === "upload_temp_url") return json({ result_json: JSON.stringify(uploadAnswer) })
      if (name === "listen_audio") return json({ result_json: JSON.stringify({ text: "你好" }) })
      return json({ error: "unexpected " + name }, 500)
    })
    const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
    const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000 }
    const out = await hooks.auth.loader(async () => auth)
    const m = await multipart(form(MP3, { model: TRANSCRIBE_MODEL_ID }))
    await withFakeFetch(() => new Response("ok"), async () => {
      const res = await out.fetch(f.origin + "/mavis/api/v1/llm/v1/audio/transcriptions", { method: "POST", headers: m.headers, body: m.body })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ text: "你好" })
    })
  } finally {
    f?.close()
  }
})
