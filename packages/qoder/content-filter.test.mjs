// plugins#1264 (pedh): a routing-group request got "API Error: 406 Qoder:
// Session blocked", one try, failure category other, and no other member
// asked. Qoder's HTTP 406 is its content safety check refusing the
// conversation (Qwen Code, Qoder's own CLI on the same backend, reads it as
// content filtered; its maintainers confirm it in QwenLM/qwen-code#16915,
// whose reporter's log has "406: Session blocked, Please clear context try
// again"). The plugin says so the way magpie reads a refusal: a 400 whose
// error type is content_filter, Qoder's 406 as the code. magpie's routing
// then decides whether another candidate is asked; the plugin asks Qoder
// once, keeps the sign-in, and rests nothing. The original body wasn't
// captured, so each shape it can come in is here: HTTP 406 as text or
// JSON, Qoder's code 406 in a 400, and the SSE envelope's statusCodeValue.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { QoderAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
const budget = _internal.QUEUE.budget
beforeEach(() => (_internal.QUEUE.budget = 0))
afterEach(() => {
  globalThis.fetch = real
  _internal.QUEUE.budget = budget
  _internal.TASKS.clear()
})

const API_CHAT = "https://api3.qoder.sh/v1/chat/completions"
const ask = (stream = false) => ({ method: "POST", body: JSON.stringify({ model: "ultimate", stream, messages: [{ role: "user", content: "hi" }] }) })
const LISTING = { chat: [{ key: "ultimate", display_name: "Ultimate", enable: true }] }
const json = (v) => new Response(JSON.stringify(v), { headers: { "Content-Type": "application/json" } })
const line = (body, statusCodeValue = 200) =>
  `data:${JSON.stringify({ headers: {}, body: typeof body === "string" ? body : JSON.stringify(body), statusCodeValue, statusCode: statusCodeValue === 200 ? "OK" : "NOT_ACCEPTABLE" })}\n\n`
const sse = (text) => new Response(text, { headers: { "Content-Type": "text/event-stream" } })

// the loader's fetch against the listing and a chat reply; chats counts the
// chat requests Qoder was sent, sets what the plugin wrote to the account
async function chat(reply) {
  const auth = { type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000, accountId: "one@x", uid: "u1", machineId: "m1" }
  const seen = { chats: 0 }
  globalThis.fetch = async (url) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith("/model/list")) return json(LISTING)
    if (path.endsWith("/ask/finish")) return json({ success: true })
    seen.chats++
    return reply()
  }
  const sets = []
  const hooks = await QoderAuthPlugin({ client: { auth: { set: async ({ body }) => sets.push(body) } } })
  const l = await hooks.auth.loader(async () => auth)
  return { fetch: l.fetch, sets, seen }
}

const BLOCKED = "Session blocked"
const BLOCKED_LONG = "Session blocked, Please clear context try again"

for (const [label, reply, said] of [
  ["HTTP 406, text", () => new Response(BLOCKED, { status: 406 }), BLOCKED],
  ["HTTP 406, the longer text", () => new Response(BLOCKED_LONG, { status: 406 }), BLOCKED_LONG],
  ["HTTP 406, JSON message", () => new Response(JSON.stringify({ message: BLOCKED }), { status: 406, headers: { "Content-Type": "application/json" } }), BLOCKED],
  ["Qoder's code 406 in a 400", () => new Response(JSON.stringify({ code: 406, message: BLOCKED }), { status: 400, headers: { "Content-Type": "application/json" } }), BLOCKED],
  ["the stream's statusCodeValue 406", () => sse(line(BLOCKED_LONG, 406)), BLOCKED_LONG],
  ["code 406 inside an OK frame", () => sse(line({ code: "406", message: BLOCKED })), BLOCKED],
]) {
  test(`${label} is a content_filter refusal, asked once, the sign-in untouched`, async () => {
    const { fetch, sets, seen } = await chat(reply)
    const res = await fetch(API_CHAT, ask())
    expect(res.status).toBe(400)
    expect(res.headers.get("X-Magpie-Sign-In")).toBeNull()
    expect(res.headers.get("Retry-After")).toBeNull()
    const { error } = await res.json()
    expect(error.type).toBe("content_filter")
    expect(error.code).toBe(406)
    // Qoder's words first, as magpie shows a plugin's message
    expect(error.message.startsWith(said + " — Qoder's content safety check refused this conversation (406)")).toBe(true)
    expect(seen.chats).toBe(1)
    expect(sets).toEqual([])
  })
}

test("a streamed request refused before any answer is the same 400, not a stream", async () => {
  const { fetch, seen } = await chat(() => sse(line(BLOCKED, 406)))
  const res = await fetch(API_CHAT, ask(true))
  expect(res.status).toBe(400)
  expect((await res.json()).error).toMatchObject({ type: "content_filter", code: 406 })
  expect(seen.chats).toBe(1)
})

test("refused after the answer began, the stream's error says content_filter and nothing is asked again", async () => {
  const text = line({ choices: [{ delta: { content: "Hi" }, index: 0 }], object: "chat.completion.chunk" }) + line(BLOCKED, 406)
  const { fetch, seen } = await chat(() => sse(text))
  const res = await fetch(API_CHAT, ask(true))
  expect(res.status).toBe(200)
  const body = await res.text()
  expect(body).toContain('"content":"Hi"')
  const err = body.split("\n").find((l) => l.includes('"error"'))
  expect(JSON.parse(err.slice(5)).error).toMatchObject({ type: "content_filter", code: 406 })
  expect(seen.chats).toBe(1)
})

test("only Qoder's 406 is a content refusal: other codes, words and statuses read as before", () => {
  const f = _internal.failure
  // another code of Qoder's under an HTTP 406 is that code's
  expect(f(406, JSON.stringify({ code: "416", message: "not supported" }))).toEqual({ status: 400, message: "Qoder refused the request (416): not supported", signIn: "" })
  expect(f(406, JSON.stringify({ code: "110", message: "credits used up" }))).toEqual({ status: 429, message: "usage limit reached: credits used up", signIn: "" })
  // "blocked" in words alone, under another status, is not a refusal of content
  expect(f(400, BLOCKED).type).toBeUndefined()
  expect(f(400, JSON.stringify({ message: BLOCKED })).type).toBeUndefined()
  expect(f(403, BLOCKED)).toMatchObject({ status: 401, lapsed: true })
  expect(f(503, BLOCKED)).toEqual({ status: 503, message: BLOCKED })
  // a 406 in a message's text, not its code, is not Qoder's code
  expect(f(400, JSON.stringify({ code: "416", message: "406 Session blocked" })).type).toBeUndefined()
})
