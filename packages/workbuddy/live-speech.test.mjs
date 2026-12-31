// WorkBuddy AI's transcription (plugins#3152): its server fails every
// recording posted to /agenttool/v1/asr (502, code 15053), so it is sent
// over the WebSocket its 5.13.4 app opens, /v2/audio/asr?model=cloud-asr-3.
// The messages below are that server's own, as it answered on 2026-12-31.
import { afterEach, expect, test } from "bun:test"
import { WorkBuddyAIAuthPlugin, WorkBuddyAuthPlugin, _internal } from "./index.mjs"

const { wavPcm, heardLive, heardText, SITES } = _internal
const realFetch = globalThis.fetch
const RealSocket = globalThis.WebSocket
let server
afterEach(() => {
  globalThis.fetch = realFetch
  globalThis.WebSocket = RealSocket
  server?.stop(true)
  server = undefined
})

const auth = { type: "oauth", access: "tok", refresh: "r", expires: Date.now() + 3600_000, uid: "u-1", domain: "www.workbuddy.ai" }

// live is WorkBuddy AI's server on this computer: every WebSocket and fetch
// of the plugin's goes to it, whatever its host. say(ws, message, got)
// answers a message; refuse(request) may answer the opening instead.
const live = ({ say, refuse }) => {
  const got = { opened: [], events: [], pcm: [], posts: [], proxies: [], closed: 0 }
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, srv) {
      const u = new URL(req.url)
      if (req.method === "POST") {
        got.posts.push(u.pathname)
        if (u.pathname.endsWith("/asr")) return Response.json({ code: 15053, msg: "ASR recognition failed" }, { status: 502 })
        return Response.json({ code: 0, data: { accessToken: "tok-2", refreshToken: "r-2", expiresIn: 3600, tokenType: "Bearer", domain: "www.workbuddy.ai" } })
      }
      got.opened.push({ path: u.pathname + u.search, headers: Object.fromEntries(req.headers), upgrade: req.headers.has("upgrade") })
      const no = refuse?.(req)
      if (no) return no
      return srv.upgrade(req) ? undefined : new Response("upgrade", { status: 426 })
    },
    websocket: {
      message(ws, m) {
        if (typeof m === "string") got.events.push(JSON.parse(m))
        else got.pcm.push(Buffer.from(m))
        say(ws, typeof m === "string" ? JSON.parse(m).event : "", got)
      },
      close: () => void got.closed++,
    },
  })
  const here = (url) => {
    const u = new URL(String(url?.url ?? url))
    got.host = u.host
    return `${/^ws/.test(u.protocol) ? "ws" : "http"}://127.0.0.1:${server.port}${u.pathname}${u.search}`
  }
  globalThis.fetch = (url, init) => realFetch(here(url), init)
  globalThis.WebSocket = class extends RealSocket {
    constructor(url, opts) {
      got.proxies.push(opts?.proxy ?? "")
      super(here(url), { headers: opts?.headers })
    }
  }
  return got
}
const id = { id: "i-1", model: "cloud-asr-3", voice_id: "v-1" }
const started = JSON.stringify({ code: 0, event: "asr.started", type: "asr.started", ...id })
const said = (type, text, more) => JSON.stringify({ code: 0, data: { text, sentences: [{ index: 0, text, is_final: type === "asr.done" }] }, event: type, type, ...id, ...more })
const heard = (ws, event) => {
  if (event === "asr.start") ws.send(started)
  if (event === "asr.end") {
    ws.send(said("asr.result", "Please move"))
    ws.send(said("asr.done", "Please move the meeting.", { usage: { audio_second: 0.5, credit: 0 } }))
    ws.close(1000)
  }
}

// wav is samples (-1..1, one list a channel) as a WAV file
const wav = (channels, rate, bits = 16, { tag = 1, size, junk } = {}) => {
  const n = channels[0].length
  const w = bits / 8
  const data = Buffer.alloc(n * channels.length * w)
  channels.forEach((c, k) =>
    c.forEach((v, i) => {
      const at = (i * channels.length + k) * w
      if (tag === 3) data.writeFloatLE(v, at)
      else if (bits === 8) data[at] = Math.round(v * 127) + 128
      else data.writeIntLE(Math.round(v * (2 ** (bits - 1) - 1)), at, w)
    }),
  )
  const h = Buffer.alloc(24)
  h.write("fmt ", 0, "latin1")
  h.writeUInt32LE(16, 4)
  h.writeUInt16LE(tag, 8)
  h.writeUInt16LE(channels.length, 10)
  h.writeUInt32LE(rate, 12)
  h.writeUInt32LE(rate * channels.length * w, 16)
  h.writeUInt16LE(channels.length * w, 20)
  h.writeUInt16LE(bits, 22)
  const d = Buffer.alloc(8)
  d.write("data", 0, "latin1")
  d.writeUInt32LE(size ?? data.length, 4)
  return Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVE", "latin1"), junk ?? Buffer.alloc(0), h, d, data])
}
const tone = (n, rate, hz = 200) => Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate))

const loaded = async (plugin, a = auth, magpie) => (await plugin({ client: { auth: { set: async () => {} } }, magpie })).auth.loader(async () => a)
const hear = async (opts, file, fields = {}, signal) => {
  const f = new FormData()
  f.set("model", "workbuddy-transcribe")
  for (const [k, v] of Object.entries(fields)) f.set(k, v)
  f.set("file", new Blob([file], { type: "audio/wav" }), "recording.wav")
  const r = new Response(f)
  return opts.fetch("plugin://workbuddy/v1/audio/transcriptions", { method: "POST", headers: { "content-type": r.headers.get("content-type") }, body: new Uint8Array(await r.arrayBuffer()), signal })
}

test("WorkBuddy AI's transcription goes over the app's WebSocket, whole and in order", async () => {
  const got = live({ say: heard })
  const file = wav([tone(8000, 16000)], 16000)
  const res = await hear(await loaded(WorkBuddyAIAuthPlugin), file)
  expect([res.status, await res.json()]).toEqual([200, { text: "Please move the meeting." }])
  expect(got.host).toBe("www.workbuddy.ai")
  expect(got.posts).toEqual([])
  expect(got.opened).toHaveLength(1)
  expect(got.opened[0].path).toBe("/v2/audio/asr?model=cloud-asr-3")
  const h = got.opened[0].headers
  expect([h.authorization, h["x-user-id"], h["x-domain"], h["x-ide-type"], h["x-ide-name"]]).toEqual(["Bearer tok", "u-1", "www.workbuddy.ai", "WorkBuddy", "WorkBuddy"])
  expect(h["user-agent"]).toMatch(/^WorkBuddy\/\d+\.\d+\.\d+$/)
  for (const k of ["x-request-id", "x-conversation-id", "x-conversation-request-id", "x-conversation-message-id"]) expect(h[k]).toMatch(/^[0-9a-f-]{36}$/)
  expect(h["x-enterprise-id"]).toBeUndefined()
  expect(got.events).toEqual([{ event: "asr.start", audio: { format: "pcm", sample_rate: 16000, channel: 1 } }, { event: "asr.end" }])
  expect(got.pcm.map((p) => p.length)).toEqual([6400, 6400, 3200])
  expect(Buffer.concat(got.pcm).equals(file.subarray(44))).toBe(true)
})

test("text is answered as text", async () => {
  live({ say: heard })
  const res = await hear(await loaded(WorkBuddyAIAuthPlugin), wav([tone(800, 16000)], 16000), { response_format: "text" })
  expect([res.headers.get("content-type").split(";")[0], await res.text()]).toEqual(["text/plain", "Please move the meeting."])
})

test("the China build's transcription is posted as before", async () => {
  const got = live({ say: heard })
  await hear(await loaded(WorkBuddyAuthPlugin, { ...auth, domain: "www.codebuddy.cn" }), wav([tone(800, 16000)], 16000))
  expect([got.posts, got.opened]).toEqual([["/agenttool/v1/asr"], []])
})

test("the recording isn't sent all at once: a long one so sent lost its connection", async () => {
  const got = live({ say: heard })
  // four seconds, at ten times the pace of speech
  const began = performance.now()
  const res = await hear(await loaded(WorkBuddyAIAuthPlugin), wav([tone(64000, 16000)], 16000))
  expect(res.status).toBe(200)
  expect(performance.now() - began).toBeGreaterThan(300)
  expect(got.pcm).toHaveLength(20)
})

test("the server's own error is said, one about the audio as the request's", async () => {
  const fail = (error) => (ws, event) => event === "asr.start" ? ws.send(started) : event === "asr.end" && (ws.send(JSON.stringify({ error, type: "error", ...id })), ws.close(1011, "internal_error"))
  live({ say: fail({ message: "upstream connection lost", type: "upstream_error", code: "upstream_error" }) })
  let res = await hear(await loaded(WorkBuddyAIAuthPlugin), wav([tone(800, 16000)], 16000))
  expect([res.status, (await res.json()).error.message]).toEqual([502, "WorkBuddy couldn't transcribe it: upstream connection lost (code upstream_error)"])
  server.stop(true)
  live({ say: fail({ message: "can't decode", type: "invalid_request_error", code: "invalid_request_error" }) })
  res = await hear(await loaded(WorkBuddyAIAuthPlugin), wav([tone(800, 16000)], 16000))
  expect(res.status).toBe(400)
})

test("a connection closed before the transcript is a failure, never half a transcript", async () => {
  live({ say: (ws, event) => event === "asr.start" ? ws.send(started) : event === "asr.end" && (ws.send(said("asr.result", "Please")), ws.close(1011, "gone")) })
  const res = await hear(await loaded(WorkBuddyAIAuthPlugin), wav([tone(800, 16000)], 16000))
  expect(res.status).toBe(502)
  expect((await res.json()).error.message).toContain("closed before the transcript was done (1011 gone)")
})

test("a server that says nothing ends in 504, and its connection is closed", async () => {
  const got = live({ say: () => {} })
  const res = await heardLive(SITES["workbuddy-ai"], { ...auth }, Buffer.alloc(3200), { quiet: 150 })
  expect([res.status, (await res.json()).msg]).toEqual([504, expect.stringContaining("it said nothing for")])
  for (let i = 0; i < 200 && !got.closed; i++) await Bun.sleep(10)
  expect(got.closed).toBe(1)
})

test("a client that left ends the transcription", async () => {
  const leave = new AbortController()
  const got = live({ say: (ws, event) => event === "asr.start" && leave.abort(new Error("left")) })
  await expect(hear(await loaded(WorkBuddyAIAuthPlugin), wav([tone(800, 16000)], 16000), {}, leave.signal)).rejects.toThrow("left")
  for (let i = 0; i < 200 && !got.closed; i++) await Bun.sleep(10)
  expect(got.closed).toBe(1)
})

test("an opening refused for its token renews the sign-in once and is asked again", async () => {
  const no = () => new Response("<html>401</html>", { status: 401, headers: { "www-authenticate": 'Bearer realm="copilot", error="invalid_token"' } })
  const got = live({ say: heard, refuse: (req) => (req.headers.get("authorization") === "Bearer tok-2" ? null : no()) })
  const res = await hear(await loaded(WorkBuddyAIAuthPlugin), wav([tone(800, 16000)], 16000))
  expect([res.status, await res.json()]).toEqual([200, { text: "Please move the meeting." }])
  expect(got.posts).toHaveLength(1) // the renewal
  // refused, asked why, then opened with the new token
  expect(got.opened.map((o) => [o.upgrade, o.headers.authorization])).toEqual([[true, "Bearer tok"], [false, "Bearer tok"], [true, "Bearer tok-2"]])
})

test("a refusal that isn't the token's goes back as it is, no sign-in spent", async () => {
  const got = live({ say: heard, refuse: () => Response.json({ code: 11, msg: "no speech on this plan" }, { status: 403 }) })
  const res = await hear(await loaded(WorkBuddyAIAuthPlugin), wav([tone(800, 16000)], 16000))
  expect([res.status, (await res.json()).error.message]).toEqual([403, "WorkBuddy couldn't transcribe it: no speech on this plan (code 11)"])
  expect(got.posts).toEqual([])
})

test("the WebSocket takes the proxy the account's requests take", async () => {
  const got = live({ say: heard })
  const asked = []
  const magpie = { proxy: async (url) => (asked.push(url), "http://127.0.0.1:9") }
  await hear(await loaded(WorkBuddyAIAuthPlugin, auth, magpie), wav([tone(800, 16000)], 16000))
  expect(asked).toEqual(["https://www.workbuddy.ai/v2/audio/asr?model=cloud-asr-3"])
  expect(got.proxies).toEqual(["http://127.0.0.1:9"])
})

test("sentences the server ran together are told apart, Chinese ones aren't", () => {
  const of = (...t) => ({ text: t.join(""), sentences: t.map((text, index) => ({ index, text })) })
  expect(heardText(of("The bug is fixed now.", "Third, we need a date."))).toBe("The bug is fixed now. Third, we need a date.")
  expect(heardText(of("会议改到周五。", "请把纪要发我。"))).toBe("会议改到周五。请把纪要发我。")
  expect(heardText({ text: "One. Two. Three.", sentences: [{ text: "One." }, { text: "Two." }] })).toBe("One. Two. Three.")
  expect(heardText({ text: "No sentences" })).toBe("No sentences")
  expect(heardText(undefined)).toBe("")
})

test("a file that isn't WAV is refused unsent, saying what to send", async () => {
  const got = live({ say: heard })
  const res = await hear(await loaded(WorkBuddyAIAuthPlugin), Buffer.from("ID3 an mp3"))
  expect([res.status, (await res.json()).error.message]).toEqual([400, expect.stringContaining("Convert it to WAV")])
  expect([got.opened, got.posts]).toEqual([[], []])
})

// The rate is the file's own word: 80 samples said to be at 1 Hz are 80
// seconds, 2.5 MB at 16 kHz, and a megabyte of them 32 GB, in the process
// every plugin runs in.
test("a WAV that would grow without end is refused before it is converted", async () => {
  const got = live({ say: heard })
  const fetch = await loaded(WorkBuddyAIAuthPlugin)
  const slow = await hear(fetch, wav([tone(80, 8000)], 1, 8))
  expect([slow.status, (await slow.json()).error.message]).toEqual([400, expect.stringContaining("at 1 Hz, too low for speech")])
  expect(wavPcm(wav([tone(80, 8000)], 3999))).toEqual({ error: expect.stringContaining("at 3999 Hz") })
  expect(wavPcm(wav([tone(80, 8000)], 4000)).length).toBe(640)
  // two hours and a second at 4 kHz: 28.8 MB that would be 230 MB
  const long = wav([[0]], 4000, 8)
  const hours = (s) => Buffer.concat([long.subarray(0, 40), Buffer.alloc(4), Buffer.alloc(s * 4000, 128)])
  const res = await hear(fetch, hours(7201))
  expect([res.status, (await res.json()).error.message]).toEqual([400, expect.stringContaining("120 minutes long: send it in parts of 120 minutes at most")])
  expect(wavPcm(hours(60)).length).toBe(60 * 32000)
  expect([got.opened, got.posts]).toEqual([[], []])
})

test("any PCM WAV becomes 16 kHz mono PCM16", () => {
  const near = (pcm, n, hz = 200) => {
    expect(Math.abs(pcm.length / 2 - n)).toBeLessThanOrEqual(1)
    // the same tone at 16 kHz, a few samples at the ends aside
    let worst = 0
    for (let i = 4; i < pcm.length / 2 - 4; i++) worst = Math.max(worst, Math.abs(pcm.readInt16LE(i * 2) / 32768 - 0.5 * Math.sin((2 * Math.PI * hz * i) / 16000)))
    expect(worst).toBeLessThan(0.05)
  }
  for (const bits of [8, 16, 24, 32]) near(wavPcm(wav([tone(1600, 16000)], 16000, bits)), 1600)
  near(wavPcm(wav([tone(1600, 16000)], 16000, 32, { tag: 3 })), 1600)
  near(wavPcm(wav([tone(4800, 48000), tone(4800, 48000)], 48000)), 1600)
  near(wavPcm(wav([tone(4410, 44100)], 44100)), 1600)
  near(wavPcm(wav([tone(800, 8000)], 8000)), 1600)
  // two channels of opposite sound cancel out: they are mixed, not picked
  const t = tone(1600, 16000)
  const both = wavPcm(wav([t, t.map((v) => -v)], 16000))
  for (let i = 0; i < both.length; i += 2) expect(Math.abs(both.readInt16LE(i))).toBeLessThanOrEqual(1)
  // a chunk before the format, and a size left 0 or all ones by a recorder
  const junk = Buffer.from("LIST\x03\0\0\0abc\0", "latin1")
  for (const size of [undefined, 0, 0xffffffff]) near(wavPcm(wav([t], 16000, 16, { size, junk })), 1600)
  // what isn't PCM: another codec, a cut header, no audio chunk
  expect(wavPcm(wav([t], 16000, 16, { tag: 2 }))).toBeNull()
  expect(wavPcm(Buffer.from("RIFF"))).toBeNull()
  expect(wavPcm(wav([t], 16000).subarray(0, 36))).toBeNull()
})
