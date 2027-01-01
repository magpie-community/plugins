// Qoder can send a model's refusal of a request past its context window
// behind "Error in upstream response": qoder/dfmodel refused 921,784
// tokens of messages plus a 128,400 completion budget, 1,050,184 against
// its 1,048,576, and the plugin read the prefix as the vendor failing and
// answered 502. magpie asks a 502 again, so a manual /compact met 6 such
// 502s with the same counts and never finished (plugins#3034). It is the
// request's 400, with the vendor's counts kept; any other "Error in
// upstream response" stays a 502 for magpie to ask again.
import { afterEach, expect, test } from "bun:test"
import { QoderAuthPlugin, _internal } from "./index.mjs"

const { failure } = _internal
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const UPSTREAM = "Error in upstream response"
// the issue's own words, from the compaction request
const TOO_LONG =
  "This model's maximum context length is 1048576 tokens. However, you requested 1050184 tokens (921784 in the messages, 128400 in the completion). Please reduce the length of the messages or completion."
const PREFIXED = UPSTREAM + ": " + TOO_LONG
const COUNTS = "1050184 tokens (921784 in the messages, 128400 in the completion)"

const account = () => ({
  type: "oauth",
  access: "jt",
  refresh: "rt",
  expires: Date.now() + 3_600_000,
  uid: "u1",
  machineId: "m1",
})

// the loader's fetch against a listing and a chat reply the test gives
async function chat(reply) {
  const auth = account()
  globalThis.fetch = async (url) => {
    const u = new URL(String(url))
    if (u.pathname.endsWith("/model/list")) return Response.json({ chat: [{ key: "dfmodel", display_name: "DeepSeek-Flash", enable: true, max_input_tokens: 1048576 }] })
    if (u.pathname === "/api/v1/jobToken/refresh") return Response.json({ token: "jt", refresh_token: "rt", expires_in: 3_600_000 })
    return reply()
  }
  const hooks = await QoderAuthPlugin({ client: { auth: { set: async () => {} } } })
  const l = await hooks.auth.loader(async () => auth)
  return (stream) =>
    l.fetch("https://api3.qoder.sh/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "dfmodel", stream, messages: [{ role: "user", content: "hi" }] }),
    })
}

const sse = (v) => new Response("data: " + JSON.stringify(v) + "\n\n", { headers: { "Content-Type": "text/event-stream" } })

test("a context length refusal behind \"Error in upstream response\" is the request's 400, counts kept", () => {
  for (const [how, status, text, kept] of [
    ["Qoder's JSON", 400, JSON.stringify({ message: PREFIXED }), COUNTS],
    ["plain text", 400, PREFIXED, COUNTS],
    ["details as a JSON string", 400, JSON.stringify({ message: UPSTREAM, details: JSON.stringify({ error: { message: TOO_LONG } }) }), COUNTS],
    ["details as an object", 400, JSON.stringify({ message: UPSTREAM, details: { error: { message: TOO_LONG } } }), COUNTS],
    ["a code beside it", 400, JSON.stringify({ code: "500", message: PREFIXED }), COUNTS],
    ["said inside an OK frame, read as a 502", 502, JSON.stringify({ error: { message: PREFIXED } }), COUNTS],
  ]) {
    const f = failure(status, text)
    expect([how, f.status, f.signIn]).toEqual([how, 400, ""])
    expect(f.message).toContain(kept)
  }
})

test("the same refusal without the prefix stays the 400 it was", () => {
  const f = failure(400, JSON.stringify({ message: TOO_LONG }))
  expect(f.status).toBe(400)
  expect(f.message).toBe(TOO_LONG)
})

test("any other \"Error in upstream response\" stays a 502, the account unmarked", () => {
  for (const text of [UPSTREAM, UPSTREAM + ": upstream connect error or disconnect/reset before headers", UPSTREAM + ": {\"code\":\"InternalError\",\"message\":\"model service unavailable\"}"]) {
    expect(failure(400, JSON.stringify({ message: text }))).toEqual({ status: 502, message: text, signIn: "" })
  }
  expect(failure(502, "")).toEqual({ status: 502, message: "Bad Gateway" })
})

test("a max_tokens range refusal behind the prefix is still its own 400 with the ceiling", () => {
  const f = failure(400, JSON.stringify({ message: UPSTREAM, details: JSON.stringify({ error: { message: "Range of max_tokens should be [1, 131072]" } }) }))
  expect([f.status, f.maxTokens]).toEqual([400, 131072])
})

for (const stream of [false, true]) {
  test("stream=" + stream + ": the prefixed context length refusal reaches the client as a 400 over HTTP and in the stream", async () => {
    for (const [how, reply] of [
      ["an HTTP 400 with Qoder's JSON", () => new Response(JSON.stringify({ message: PREFIXED }), { status: 400 })],
      ["a 400 in the stream's envelope", () => sse({ headers: {}, body: JSON.stringify({ message: PREFIXED }), statusCodeValue: 400, statusCode: "BAD_REQUEST" })],
    ]) {
      const ask = await chat(reply)
      const res = await ask(stream)
      expect([how, res.status, res.headers.get("X-Magpie-Sign-In")]).toEqual([how, 400, null])
      expect((await res.json()).error.message).toBe(PREFIXED)
    }
  })

  test("stream=" + stream + ": an ordinary upstream failure reaches the client as a 502, as before", async () => {
    for (const [how, reply] of [
      ["an HTTP 400 with Qoder's JSON", () => new Response(JSON.stringify({ message: UPSTREAM }), { status: 400 })],
      ["a 400 in the stream's envelope", () => sse({ headers: {}, body: JSON.stringify({ message: UPSTREAM }), statusCodeValue: 400, statusCode: "BAD_REQUEST" })],
    ]) {
      const ask = await chat(reply)
      const res = await ask(stream)
      expect([how, res.status, res.headers.get("X-Magpie-Sign-In")]).toEqual([how, 502, null])
      expect((await res.json()).error.message).toBe(UPSTREAM)
    }
  })
}
