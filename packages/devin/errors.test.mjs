// A request Devin fails is answered with the status and words magpie's
// built-in Devin (internal/gateway/devin.go, devinFailure) gave it, so the
// gateway moves on to the next account or member as it did. magpie puts
// "Devin: " before the message itself.
import { afterEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const { PB, frame } = _internal
const enc = new TextEncoder()
const end = (obj) => {
  const b = enc.encode(JSON.stringify(obj))
  const out = new Uint8Array(5 + b.length)
  out[0] = 2
  new DataView(out.buffer).setUint32(1, b.length)
  out.set(b, 5)
  return out
}
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) out.set(p, (i += p.length) - p.length)
  return out
}

const ask = async (reply, stream = false, complete = _internal.complete) => {
  globalThis.fetch = async () => reply()
  const res = await complete(
    { key: "k", server: "https://devin.test", families: _internal.familiesOf(_internal.SNAPSHOT) },
    { model: "swe-2", stream, messages: [{ role: "user", content: "hi" }] },
  )
  return { status: res.status, body: await res.text(), signIn: res.headers.get("X-Magpie-Sign-In") }
}
const errOf = (r) => JSON.parse(r.body).error.message

test("an HTTP error that says nothing is worded as Go's status text", async () => {
  const r = await ask(() => new Response("", { status: 402 }))
  expect(r.status).toBe(402)
  expect(errOf(r)).toBe("Payment Required")
})

test("a stream that ends on resource_exhausted before anything is a 429 without a second Devin:", async () => {
  const r = await ask(() => new Response(end({ error: { code: "resource_exhausted", message: "daily quota used up" } })), true)
  expect(r.status).toBe(429)
  expect(errOf(r)).toBe("usage limit reached: daily quota used up")
})

test("a too-long conversation is the built-in's 400", async () => {
  const r = await ask(() => new Response(end({ error: { code: "invalid_argument", message: "prompt is too long" } })))
  expect(r.status).toBe(400)
  expect(errOf(r)).toBe("input is too long for the model's context: prompt is too long")
})

// the built-in answered it 401 and left the account as it was
test("a refused key is the built-in's 401, the account kept", async () => {
  const r = await ask(() => new Response(JSON.stringify({ code: "unauthenticated", message: "bad key" }), { status: 401 }))
  expect(r.status).toBe(401)
  expect(errOf(r)).toBe("bad key — sign in to Devin again")
  expect(r.signIn).toBe("kept")
})

test("unauthenticated at the stream's end is a 401 that keeps the account too", async () => {
  const r = await ask(() => new Response(end({ error: { code: "unauthenticated", message: "key revoked" } })))
  expect(r.status).toBe(401)
  expect(errOf(r)).toBe("key revoked — sign in to Devin again")
  expect(r.signIn).toBe("kept")
})

test("no key to send is a 401 that keeps the account", async () => {
  const { DevinAuthPlugin } = await import("./index.mjs")
  const hooks = await DevinAuthPlugin()
  let auth = { type: "api", key: "k", metadata: {} }
  const opts = await hooks.auth.loader(async () => auth)
  auth = null
  const res = await opts.fetch("https://devin.test/v1/chat/completions", { method: "POST", body: "{}" })
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
})

test("an empty reply is the built-in's 502 of a broken-off one", async () => {
  const r = await ask(() => new Response(""))
  expect(r.status).toBe(502)
  expect(errOf(r)).toBe("the reply broke off: EOF")
})

test("an error after metadata fails before the stream opens", async () => {
  const empty = new Uint8Array(5) // a message frame with no fields
  const r = await ask(() => new Response(join(empty, end({ error: { code: "resource_exhausted", message: "rate limit" } }))), true)
  expect(r.status).toBe(429)
  expect(errOf(r)).toBe("usage limit reached: rate limit")
})

// a success cleared no mark the built-in's account could have had
test("a metadata-only answer fails and keeps the account signed in", async () => {
  for (const stream of [false, true]) {
    const r = await ask(() => new Response(join(new Uint8Array(5), end({}))), stream)
    expect(r.status).toBe(502)
    expect(errOf(r)).toContain("empty reply")
    expect(r.signIn).toBe("kept")
  }
})

// #2086: Devin's Connect end frame is what confirms the reply, including
// when the model already sent its own finish reason.
const firstPart = "Here is the first part."
const textFrame = frame(new PB().str(3, firstPart).done())
// a whole reply's last frame: its stop and its token count
const stopFrame = frame(new PB().varint(5, 1).bytes(7, new PB().varint(2, 2049).varint(3, 6).done()).done())
const chunksOf = (r) =>
  r.body.split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => (l === "data: [DONE]" ? "[DONE]" : JSON.parse(l.slice(6))))

test("Chat marks a reply that lost its Connect end as cut short", async () => {
  for (const bytes of [textFrame, join(textFrame, stopFrame)]) {
    const r = await ask(() => new Response(bytes), true)
    expect(r.status).toBe(200)
    const chunks = chunksOf(r)
    expect(chunks[1].choices[0].delta.content).toBe(firstPart)
    expect(chunks.at(-3)?.choices?.[0]?.delta.content).toMatch(/^\n\n\(The reply was cut short\b/)
    expect(chunks.at(-2)?.choices?.[0]?.finish_reason).toBe("stop")
    expect(chunks.at(-1)).toBe("[DONE]")
  }
})

test("Chat marks a reply that sent only reasoning as cut short", async () => {
  const reasoning = frame(new PB().str(9, "Thinking.").done())
  const chunks = chunksOf(await ask(() => new Response(reasoning), true))
  expect(chunks[1].choices[0].delta.reasoning_content).toBe("Thinking.")
  expect(chunks.at(-3)?.choices?.[0]?.delta.content ?? "").toMatch(/^\(The reply was cut short\b/)
  expect(chunks.at(-2)?.choices?.[0]?.finish_reason).toBe("stop")
  expect(chunks.at(-1)).toBe("[DONE]")
})

test("Chat finishes a reply with its Connect end normally", async () => {
  const chunks = chunksOf(await ask(() => new Response(join(textFrame, stopFrame, end({}))), true))
  expect(chunks.map((c) => c.choices?.[0]?.delta.content ?? "").join("")).toBe(firstPart)
  expect(chunks.at(-2)?.choices?.[0]?.finish_reason).toBe("stop")
  expect(chunks.at(-1)).toBe("[DONE]")
})

test("EOF before the Connect end fails a tool call even after text", async () => {
  const call = frame(new PB().bytes(6, new PB().str(1, "call_lookup").str(2, "lookup").str(3, '{"query":')).done())
  const rest = frame(new PB().bytes(6, new PB().str(3, '"fixture"}')).done())
  for (const bytes of [join(textFrame, call), join(textFrame, call, rest)]) {
    const chunks = chunksOf(await ask(() => new Response(bytes), true))
    expect(chunks.at(-1)).toEqual({ error: { message: "the reply broke off: EOF", code: 502 } })
    expect(chunks.some((c) => c.choices?.[0]?.finish_reason)).toBe(false)
    expect(chunks).not.toContain("[DONE]")
  }
})

test("EOF after metadata fails before the Chat stream opens", async () => {
  const r = await ask(() => new Response(new Uint8Array(5)), true)
  expect(r.status).toBe(502)
  expect(errOf(r)).toBeTruthy()
})

test("an error in the Connect end wins over the model finish", async () => {
  const tail = end({ error: { code: "unavailable", message: "upstream unavailable" } })
  const chunks = chunksOf(await ask(() => new Response(join(textFrame, stopFrame, tail)), true))
  expect(chunks.at(-1)).toEqual({ error: { message: "upstream unavailable", code: 503 } })
  expect(chunks.some((c) => c.choices?.[0]?.finish_reason)).toBe(false)
  expect(chunks).not.toContain("[DONE]")
})

test("a truncated Connect frame remains an error after text", async () => {
  const tail = end({}).subarray(0, -1)
  const chunks = chunksOf(await ask(() => new Response(join(textFrame, tail)), true))
  expect(chunks.at(-1)).toEqual({ error: { message: "the reply broke off: unexpected EOF", code: 502 } })
  expect(chunks).not.toContain("[DONE]")
})

test("nonstreaming replies cut short return 502", async () => {
  for (const complete of [_internal.complete, _internal.completeMessages]) {
    const r = await ask(() => new Response(textFrame), false, complete)
    expect(r.status).toBe(502)
    expect(errOf(r)).toBe("the reply broke off: EOF")
  }
})

test("a Messages stream cut short closes with its protocol error", async () => {
  const r = await ask(() => new Response(textFrame), true, _internal.completeMessages)
  expect(r.body).toContain("event: error\n")
  expect(r.body).not.toContain("event: message_stop\n")
})

// #1864: Devin answers resource_exhausted "an internal error occurred" to
// every request of 32 MiB or more to its GPT models. That is the request's
// size, not the account's usage: magpie rests an account on "usage limit",
// and every account then failed the same way.
const sized = async (reply, bytes, messages = false) => {
  globalThis.fetch = async () => reply()
  const ctx = { key: "k", server: "https://devin.test", families: _internal.familiesOf(_internal.SNAPSHOT) }
  const content = "x".repeat(bytes)
  const res = messages
    ? await _internal.completeMessages(ctx, { model: "swe-2", max_tokens: 100, messages: [{ role: "user", content }] })
    : await _internal.complete(ctx, { model: "swe-2", stream: true, messages: [{ role: "user", content }] })
  return { status: res.status, body: JSON.parse(await res.text()) }
}
const internalError = () => new Response(end({ error: { code: "resource_exhausted", message: "an internal error occurred" } }))

test("resource_exhausted for an internal error is no usage limit", async () => {
  const r = await sized(internalError, 1000)
  expect(r.status).toBe(502)
  expect(r.body.error.message).toBe("an internal error occurred")
  expect(_internal.failure(200, JSON.stringify({ code: "resource_exhausted", message: "an internal error occurred" })).status).toBe(502)
})

test("resource_exhausted for an internal error on a large request is too large, 413", async () => {
  const r = await sized(internalError, 20 << 20)
  expect(r.status).toBe(413)
  expect(r.body.error.message).toMatch(/^the request is too large for Devin: 20\.\d MiB \(Devin answered: an internal error occurred\)$/)
  const m = await sized(internalError, 20 << 20, true)
  expect(m.status).toBe(413)
  expect(m.body.error.type).toBe("request_too_large")
})

test("a quota or limit stays a usage limit, on a large request too", async () => {
  for (const message of ["daily quota used up", "rate limit", "internal error: usage limit exceeded"]) {
    const r = await sized(() => new Response(end({ error: { code: "resource_exhausted", message } })), 20 << 20)
    expect(r.status).toBe(429)
    expect(r.body.error.message).toBe("usage limit reached: " + message)
  }
})

// #2685 (jjaychen1e): Devin cut Gemini 4 replies off mid-sentence and closed
// the stream with a clean Connect end ({}) and no token count (field 7).
// It was answered as a whole reply ending "stop", its output tokens made
// up from its bytes and its input 0. A whole reply's last frame always
// counts its tokens (testdata/gemini-tool-reply.bin, empty-reply.bin).
test("a Connect end with no token count is a reply broken off, not one that stopped", async () => {
  const thinking = frame(new PB().str(9, "Let me check the").done())
  const call = frame(new PB().bytes(6, new PB().str(1, "call_1").str(2, "Read").str(3, '{"path":"a"}')).varint(5, 10).done())
  const message = "the reply broke off: Devin ended the stream without the reply's token count"
  // text: the Chat stream keeps it and says it was cut short
  let chunks = chunksOf(await ask(() => new Response(join(textFrame, end({}))), true))
  expect(chunks.map((c) => c.choices?.[0]?.delta.content ?? "").join("")).toMatch(/^Here is the first part\.\n\n\(The reply was cut short\b/)
  expect(chunks.some((c) => c.usage)).toBe(false)
  // thinking only: no reply came, so it is said cut short too
  chunks = chunksOf(await ask(() => new Response(join(thinking, end({}))), true))
  expect(chunks.at(-3)?.choices?.[0]?.delta.content ?? "").toMatch(/^\(The reply was cut short\b/)
  // a tool call: its arguments aren't confirmed, so it fails
  chunks = chunksOf(await ask(() => new Response(join(textFrame, call, end({}))), true))
  expect(chunks.at(-1)).toEqual({ error: { message, code: 502 } })
  expect(chunks.some((c) => c.choices?.[0]?.finish_reason)).toBe(false)
  // whole replies, Chat and Messages: a 502 the gateway can retry
  for (const complete of [_internal.complete, _internal.completeMessages]) {
    const r = await ask(() => new Response(join(textFrame, end({}))), false, complete)
    expect(r.status).toBe(502)
    expect(errOf(r)).toBe(message)
  }
})

test("a Connect end's error with no code is a failure, not the reply's end", async () => {
  const chunks = chunksOf(await ask(() => new Response(join(textFrame, stopFrame, end({ error: { message: "stream reset" } }))), true))
  expect(chunks.at(-1)).toEqual({ error: { message: "stream reset", code: 502 } })
  expect(chunks).not.toContain("[DONE]")
})

// #2685: the note and a stop are for a client that speaks Chat. Claude Code
// and Codex, whose request magpie made over into a Chat one, end the turn on
// them; an error they ask again on. Through the loader, as magpie asks.
test("a reply broken off is an error for an agent that speaks another API", async () => {
  const { DevinAuthPlugin } = await import("./index.mjs")
  const hooks = await DevinAuthPlugin()
  const opts = await hooks.auth.loader(async () => ({ type: "api", key: "k", metadata: {} }))
  const thinking = frame(new PB().str(9, "Let me check the").done())
  const reply = async (bytes, headers) => {
    const seen = []
    globalThis.fetch = async (url, init) => {
      seen.push(Object.keys(Object.fromEntries(new Headers(init?.headers))).join(" "))
      return new Response(bytes)
    }
    const res = await opts.fetch("https://devin.test/v1/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "swe-2", stream: true, messages: [{ role: "user", content: "hi" }] }),
    })
    const body = await res.text()
    expect(seen.join(" ")).not.toContain("magpie")
    return chunksOf({ body })
  }
  const broke = { "the reply broke off: EOF": (b) => b, "the reply broke off: Devin ended the stream without the reply's token count": (b) => join(b, end({})) }
  for (const [message, cut] of Object.entries(broke)) {
    for (const api of ["anthropic", "responses", "gemini"]) {
      for (const said of [textFrame, thinking]) {
        const chunks = await reply(cut(said), { "x-magpie-caller-api": api })
        expect(chunks.at(-1)).toEqual({ error: { message, code: 502 } })
        expect(chunks.some((c) => c.choices?.[0]?.finish_reason)).toBe(false)
        expect(JSON.stringify(chunks)).not.toContain("cut short")
      }
    }
    // a Chat client, and one magpie didn't name, keep the note and the stop
    for (const headers of [{ "x-magpie-caller-api": "chat" }, {}]) {
      const chunks = await reply(cut(textFrame), headers)
      expect(chunks.at(-3)?.choices?.[0]?.delta.content).toMatch(/^\n\n\(The reply was cut short\b/)
      expect(chunks.at(-2)?.choices?.[0]?.finish_reason).toBe("stop")
      expect(chunks.at(-1)).toBe("[DONE]")
    }
  }
  // a whole reply ends as it did
  const whole = await reply(join(textFrame, stopFrame, end({})), { "x-magpie-caller-api": "anthropic" })
  expect(whole.at(-2)?.choices?.[0]?.finish_reason).toBe("stop")
  expect(whole.at(-1)).toBe("[DONE]")
})
