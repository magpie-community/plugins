// Audio through the plan's own endpoints: TTS answers a file URL, ASR takes
// the audio inline as a data URI. Both live on the token-plan host.
import { HOST, MAAS, errorResponse as err, isHttpUrl, jsonResponse as json } from "./base.mjs"

const TTS = `${HOST}/api/v1/services/audio/tts/SpeechSynthesizer`
const ASR = `${HOST}/api/v1/services/aigc/multimodal-generation/generation`

// lufeng is the 3.0 voice that answers on every account; the other two of the
// flagship set refused with an engine error when tried.
const DEFAULT_VOICE = "longanlufeng"

const MODELS = {
  "qwen-audio-3.0-tts-plus": { name: "Qwen-Audio-3.0-TTS-Plus", kind: "tts" },
  "qwen-audio-3.0-asr-flash": { name: "Qwen-Audio-3.0-ASR-Flash", kind: "asr" },
}
const NPM = "@ai-sdk/openai-compatible"

export const audioModels = () =>
  Object.fromEntries(
    Object.entries(MODELS).map(([id, spec]) => [
      id,
      {
        id,
        name: spec.name,
        tool_call: false,
        reasoning: false,
        limit: { context: 0, output: 0 },
        cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
        // a transcription model leaves its output empty, so magpie keeps it out
        // of the chat pickers; the speech model needs the API it is asked on
        modalities: spec.kind === "tts" ? { input: ["text"], output: ["audio"] } : { input: ["audio"], output: [] },
        attachment: spec.kind === "asr",
        ...(spec.kind === "tts" ? { provider: { npm: NPM, api: MAAS } } : {}),
      },
    ]),
  )

export function audioPath(input) {
  let path
  try { path = new URL(String(input), "https://local").pathname } catch { return null }
  if (/\/v1\/audio\/speech\/?$/.test(path)) return { kind: "speech" }
  if (/\/v1\/audio\/transcriptions\/?$/.test(path)) return { kind: "transcribe" }
  return null
}

const bytesOf = async (body) => {
  if (body === null || body === undefined) return new Uint8Array()
  if (typeof body === "string") return new TextEncoder().encode(body)
  if (body instanceof Uint8Array) return body
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  return new Uint8Array(await new Response(body).arrayBuffer())
}

// SIGNATURES name the audio the body really holds, so neither a multipart
// wrapper nor a mistyped content-type decides the data URI's MIME
const SIGNATURES = [
  { sig: [0x52, 0x49, 0x46, 0x46], mime: "audio/wav", format: "wav" },
  { sig: [0x49, 0x44, 0x33], mime: "audio/mpeg", format: "mp3" },
  { sig: [0x66, 0x4c, 0x61, 0x43], mime: "audio/flac", format: "flac" },
  { sig: [0x4f, 0x67, 0x67, 0x53], mime: "audio/ogg", format: "ogg" },
  { sig: [0x66, 0x74, 0x79, 0x70], mime: "audio/mp4", format: "mp4", offset: 4 },
  { sig: [0x1a, 0x45, 0xdf, 0xa3], mime: "audio/webm", format: "webm" },
  { sig: [0x23, 0x21, 0x41, 0x4d, 0x52], mime: "audio/amr", format: "amr" },
]

// a WAV header says its own sample rate (bytes 24-27, little endian)
function wavRate(bytes) {
  if (bytes.length < 28) return 16000
  let rate = 0
  for (let i = 0; i < 4; i++) rate |= bytes[24 + i] << (8 * i)
  return rate > 0 && rate < 384000 ? rate : 16000
}

// a container this file does not recognise is still audio when the request's
// own content-type says audio/*, so a rarely used codec is not refused
function fallbackAudio(bytes, init) {
  if (!bytes.length) return null
  const type = String(new Headers(init.headers).get("content-type") ?? "").split(";")[0].trim().toLowerCase()
  if (!type.startsWith("audio/")) return null
  return { bytes, mime: type, format: type.split("/")[1] || "wav", sampleRate: 16000 }
}

// the audio skips the multipart wrapper magpie may hand us: the first RIFF,
// ID3, fLaC, OggS or ftyp signature is where the file really starts
function audioBytes(bytes) {
  const at = (sig, start = 0) => {
    for (let i = start; i + sig.length <= bytes.length; i++) {
      let ok = true
      for (let j = 0; j < sig.length; j++) if (bytes[i + j] !== sig[j]) { ok = false; break }
      if (ok) return i
    }
    return -1
  }
  for (const { sig, mime, format, offset = 0 } of SIGNATURES) {
    // an mp4's ftyp follows its box size, so it is only a signature from there
    const from = offset ? at(sig, offset) : at(sig)
    const i = from < 0 ? -1 : from
    if (i >= 0) {
      // everything from the containing box's start: the size word counts too
      const body = bytes.subarray(Math.max(0, i - offset))
      return { bytes: body, mime, format, sampleRate: format === "wav" ? wavRate(body) : 16000 }
    }
  }
  return null
}

async function speech(input, init, key, fetchImpl) {
  let req = {}
  try { req = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(await bytesOf(init.body))) } catch { /* refused below */ }
  const text = String(req.input ?? req.text ?? "").trim()
  if (!text) return err(400, "a speech request needs input text")
  // "model/voice" is how the endpoint is picked: an OpenAI speech request names
  // the model and a voice, and voice names here are the plan's own (longanlufeng…)
  const voice = String(req.voice ?? DEFAULT_VOICE)
  const model = String(req.model ?? "").split("/").pop() || "qwen-audio-3.0-tts-plus"
  const format = String(req.response_format ?? "mp3")
  const body = JSON.stringify({ model, input: { text, voice, format } })
  const res = await fetchImpl(TTS, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body })
  const out = await res.json().catch(() => null)
  const url = out?.output?.audio?.url
  if (!url) return err(res.ok === false ? res.status : 502, out?.message ?? "the speech endpoint gave no audio")
  if (!isHttpUrl(url)) return err(502, "the speech endpoint gave an address that is not http(s)")
  const file = await fetchImpl(url)
  if (file.ok === false) return err(502, `the audio file could not be read (HTTP ${file.status})`)
  const type = file.headers?.get?.("content-type") ?? (format === "wav" ? "audio/wav" : "audio/mpeg")
  return new Response(await file.arrayBuffer(), { status: 200, headers: { "content-type": type } })
}

async function transcribe(init, key, fetchImpl) {
  const raw = await bytesOf(init.body)
  const found = audioBytes(raw) ?? fallbackAudio(raw, init)
  if (!found) return err(400, "a transcription request needs an audio file")
  const { bytes, mime, format, sampleRate } = found
  const data = `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`
  const body = JSON.stringify({
    model: "qwen-audio-3.0-asr-flash",
    input: { messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data } }] }] },
    parameters: { format, sample_rate: String(sampleRate) },
  })
  const res = await fetchImpl(ASR, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-dashscope-sse": "disable" },
    body,
  })
  const out = await res.json().catch(() => null)
  if (!out || res.ok === false) return err(res.ok === false ? res.status : 502, out?.message ?? "the transcription endpoint gave no answer")
  const text = out.sentence?.text ?? out.output?.text ?? out.output?.sentence?.text ?? out.text ?? ""
  return json({ text: String(text).trim() })
}

export async function handleAudioFetch(input, init = {}, { key, fetchImpl = fetch } = {}) {
  const route = audioPath(input)
  if (!route) return null
  const method = String(init.method ?? "GET").toUpperCase()
  if (method !== "POST") return err(405, "use POST for audio")
  try {
    return route.kind === "speech" ? await speech(input, init, key, fetchImpl) : await transcribe(init, key, fetchImpl)
  } catch (e) {
    return err(502, String(e?.message ?? e))
  }
}