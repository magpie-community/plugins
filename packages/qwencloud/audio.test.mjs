import { test, expect } from "bun:test"
import { audioPath, audioModels, handleAudioFetch } from "./src/audio.mjs"

test("audioPath routes speech and transcription", () => {
  expect(audioPath("http://x/v1/audio/speech")).toEqual({ kind: "speech" })
  expect(audioPath("http://x/v1/audio/transcriptions")).toEqual({ kind: "transcribe" })
  expect(audioPath("http://x/v1/chat/completions")).toBe(null)
})

test("audioModels marks TTS as audio out and ASR as audio in", () => {
  const m = audioModels()
  expect(m["qwen-audio-3.0-tts-plus"].modalities.output).toEqual(["audio"])
  expect(m["qwen-audio-3.0-asr-flash"].modalities.input).toContain("audio")
  expect(m["qwen-audio-3.0-asr-flash"].modalities.output).toEqual([])
  expect(m["qwen-audio-3.0-tts-plus"].provider.npm).toBe("@ai-sdk/openai-compatible")
})

test("speech synthesises with the endpoint and returns the audio bytes", async () => {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null })
    if (String(url).includes("SpeechSynthesizer")) return { ok: true, status: 200, json: async () => ({ output: { audio: { url: "https://oss.example/a.wav" } } }) }
    return { ok: true, status: 200, headers: new Headers({ "content-type": "audio/wav" }), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }
  }
  const res = await handleAudioFetch("http://x/v1/audio/speech", { method: "POST", body: JSON.stringify({ model: "qwencloud-plus/qwen-audio-3.0-tts-plus", input: "hello", voice: "longanlufeng" }) }, { key: "sk", fetchImpl: impl })
  expect(calls[0].url).toContain("/api/v1/services/audio/tts/SpeechSynthesizer")
  expect(calls[0].body.model).toBe("qwen-audio-3.0-tts-plus")
  expect(calls[0].body.input.text).toBe("hello")
  expect(calls[0].body.input.voice).toBe("longanlufeng")
  expect(res.headers.get("content-type")).toBe("audio/wav")
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
})

test("transcription sends the audio as a data URI and returns the text", async () => {
  let body
  const impl = async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ sentence: { text: "Please send the report." } }) } }
  const wav = new Uint8Array([82, 73, 70, 70])
  const res = await handleAudioFetch("http://x/v1/audio/transcriptions", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav.buffer }, { key: "sk", fetchImpl: impl })
  const out = await res.json()
  expect(out.text).toBe("Please send the report.")
  expect(body.input.messages[0].content[0].input_audio.data.startsWith("data:audio/wav;base64,")).toBe(true)
})

test("an unknown route is left to magpie", async () => {
  expect(await handleAudioFetch("http://x/v1/chat/completions", {}, { key: "sk" })).toBe(null)
})

test("the audio MIME comes from the bytes, not the multipart content-type", async () => {
  let body
  const impl = async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ sentence: { text: "x" } }) } }
  const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0])
  await handleAudioFetch("http://x/v1/audio/transcriptions", { method: "POST", headers: { "content-type": "multipart/form-data; boundary=abc" }, body: wav.buffer }, { key: "k", fetchImpl: impl })
  expect(body.input.messages[0].content[0].input_audio.data.startsWith("data:audio/wav;base64,")).toBe(true)
})

test("a body that is neither signed nor audio-typed is refused", async () => {
  const impl = async () => ({ ok: true, status: 200, json: async () => ({}) })
  const res = await handleAudioFetch("http://x/v1/audio/transcriptions", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new TextEncoder().encode("not audio at all").buffer }, { key: "k", fetchImpl: impl })
  expect(res.status).toBe(400)
})

test("speech refuses an upstream address that is not http(s)", async () => {
  const impl = async (url) => String(url).includes("SpeechSynthesizer")
    ? { ok: true, status: 200, json: async () => ({ output: { audio: { url: "file:///etc/passwd" } } }) }
    : { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }
  const res = await handleAudioFetch("http://x/v1/audio/speech", { method: "POST", body: JSON.stringify({ input: "hi" }) }, { key: "k", fetchImpl: impl })
  expect(res.status).toBe(502)
})

test("speech without text is a 400", async () => {
  const res = await handleAudioFetch("http://x/v1/audio/speech", { method: "POST", body: JSON.stringify({}) }, { key: "k", fetchImpl: async () => ({ ok: true, json: async () => ({}) }) })
  expect(res.status).toBe(400)
})

test("speech reports an endpoint that gives no audio", async () => {
  const impl = async () => ({ ok: true, status: 200, json: async () => ({}) })
  const res = await handleAudioFetch("http://x/v1/audio/speech", { method: "POST", body: JSON.stringify({ input: "hi" }) }, { key: "k", fetchImpl: impl })
  expect(res.status).toBe(502)
})

test("transcription reports a non-JSON reply", async () => {
  const impl = async () => ({ ok: false, status: 500, json: async () => null })
  const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0])
  const res = await handleAudioFetch("http://x/v1/audio/transcriptions", { method: "POST", body: wav.buffer }, { key: "k", fetchImpl: impl })
  expect(res.status).toBe(500)
})

test("a GET on an audio route is refused", async () => {
  const res = await handleAudioFetch("http://x/v1/audio/speech", { method: "GET" }, { key: "k" })
  expect(res.status).toBe(405)
})

test("an mp4 audio body is recognised by its ftyp box", async () => {
  let body
  const impl = async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ sentence: { text: "x" } }) } }
  const mp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
  await handleAudioFetch("http://x/v1/audio/transcriptions", { method: "POST", headers: { "content-type": "audio/mp4" }, body: mp4.buffer }, { key: "k", fetchImpl: impl })
  const uri = body.input.messages[0].content[0].input_audio.data
  expect(uri.startsWith("data:audio/mp4;base64,")).toBe(true)
  // the whole box survives, size word included
  expect(Buffer.from(uri.split(",")[1], "base64")).toEqual(Buffer.from(mp4))
})

test("a body without a signature falls back to an audio content-type", async () => {
  let body
  const impl = async (url, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ sentence: { text: "x" } }) } }
  await handleAudioFetch("http://x/v1/audio/transcriptions", { method: "POST", headers: { "content-type": "audio/amr" }, body: new Uint8Array([1, 2, 3, 4]).buffer }, { key: "k", fetchImpl: impl })
  expect(body.input.messages[0].content[0].input_audio.data.startsWith("data:audio/amr;base64,")).toBe(true)
})
