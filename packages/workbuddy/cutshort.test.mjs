// A kimi Chat reply cut before [DONE] is sealed, not relayed as-is
// (plugins#1480): kimi-k3.1-pro on copilot.tencent.com ends ~6% of its
// turns on HTTP 200 with a clean EOF and no finish_reason, no usage and
// no data: [DONE], and a strict OpenAI client fails the whole turn for
// the missing terminal frame. This is the #91 policy zed and commandcode
// already apply: a reply that said something, with no tool call left
// open, gets its finish_reason filled in and [DONE] appended; an empty
// reply, or one cut off mid-arguments, goes as it came.
import { afterEach, expect, test } from "bun:test"
import { WorkBuddyAuthPlugin, _internal } from "./index.mjs"

const { sealCut } = _internal

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const enc = new TextEncoder()
const event = (value) => `data: ${JSON.stringify(value)}\n\n`
// WorkBuddy sends finish_reason: "" on every delta; only a named reason ends
// a choice, so the fixtures carry the empty string as the vendor does.
const chunk = (delta, extra = {}) => ({
  id: "chatcmpl-kimi",
  created: 1730000000,
  model: "kimi-k3.1-pro",
  choices: [{ index: 0, delta, finish_reason: "", ...extra }],
})

function streamOf(text, step = 7) {
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < text.length; i += step) controller.enqueue(enc.encode(text.slice(i, i + step)))
      controller.close()
    },
  })
}

async function collect(res) {
  const out = await sealCut(res).text()
  const events = out
    .split("\n\n")
    .filter(Boolean)
    .map((e) => e.replace(/^data:\s?/, ""))
    .filter((e) => e && !e.startsWith(":"))
  const done = events.includes("[DONE]")
  const parsed = events.filter((e) => e !== "[DONE]").map((e) => JSON.parse(e))
  const finishes = parsed.map((v) => v.choices?.[0]?.finish_reason).filter((f) => f)
  return { out, done, parsed, finishes }
}

test("reasoning + text cut before [DONE] is sealed with finish_reason stop", async () => {
  let sse = ""
  for (const ch of "先想一想。") sse += event(chunk({ reasoning_content: ch }))
  sse += event(chunk({ content: "答案是 4。" }))

  const { out, done, finishes, parsed } = await collect(new Response(streamOf(sse), { headers: { "content-type": "text/event-stream" } }))
  expect(done).toBe(true)
  expect(finishes).toEqual(["stop"])
  const seal = parsed.find((v) => v.choices?.[0]?.finish_reason === "stop")
  expect(seal.choices[0].delta).toEqual({})
  expect(seal.id).toBe("chatcmpl-kimi")
  expect(seal.model).toBe("kimi-k3.1-pro")
  expect(out).toContain("答案是 4。")
})

test("a completed tool call cut before [DONE] is sealed with tool_calls", async () => {
  let sse = event(chunk({ content: "查一下" }))
  sse += event(chunk({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"path": "a.go"}' } }] }))

  const { done, finishes } = await collect(new Response(streamOf(sse), { headers: { "content-type": "text/event-stream" } }))
  expect(done).toBe(true)
  expect(finishes).toEqual(["tool_calls"])
})

test("a tool call's arguments streamed in pieces seal once they close", async () => {
  let sse = event(chunk({ content: "查一下" }))
  sse += event(chunk({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"path":' } }] }))
  sse += event(chunk({ tool_calls: [{ index: 0, function: { arguments: ' "a.go"}' } }] }))

  const { done, finishes } = await collect(new Response(streamOf(sse), { headers: { "content-type": "text/event-stream" } }))
  expect(done).toBe(true)
  expect(finishes).toEqual(["tool_calls"])
})

test("a body cut mid-arguments still fails: no finish_reason, no [DONE]", async () => {
  let sse = event(chunk({ content: "查一下" }))
  sse += event(chunk({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"path": ' } }] }))

  const { out, done, finishes } = await collect(new Response(streamOf(sse), { headers: { "content-type": "text/event-stream" } }))
  expect(done).toBe(false)
  expect(finishes).toEqual([])
  expect(out).toContain("call_1")
})

test("a body that said nothing still fails: no finish_reason, no [DONE]", async () => {
  let sse = event(chunk({ role: "assistant" }))

  const { out, done, finishes } = await collect(new Response(streamOf(sse), { headers: { "content-type": "text/event-stream" } }))
  expect(done).toBe(false)
  expect(finishes).toEqual([])
  expect(out).toContain("assistant")

  const empty = await collect(new Response(streamOf(""), { headers: { "content-type": "text/event-stream" } }))
  expect(empty.out).toBe("")
  expect(empty.done).toBe(false)
})

test("a body that already carried finish_reason but no [DONE] only gets [DONE]", async () => {
  let sse = event(chunk({ content: "好了" }))
  sse += event({ id: "chatcmpl-kimi", created: 1730000000, model: "kimi-k3.1-pro", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })

  const { done, finishes } = await collect(new Response(streamOf(sse), { headers: { "content-type": "text/event-stream" } }))
  expect(done).toBe(true)
  expect(finishes).toEqual(["stop"])
})

test("a reply that ended whole goes as it came", async () => {
  let sse = event(chunk({ content: "好了" }))
  sse += event({ id: "chatcmpl-kimi", created: 1730000000, model: "kimi-k3.1-pro", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
  sse += "data: [DONE]\n\n"

  const { out } = await collect(new Response(streamOf(sse), { headers: { "content-type": "text/event-stream" } }))
  expect(out).toBe(sse)
})

test("a non-streamed answer goes as it came", async () => {
  const body = JSON.stringify({ choices: [{ message: { content: "hi" } }] })
  const res = sealCut(new Response(body, { headers: { "content-type": "application/json" } }))
  expect(await res.text()).toBe(body)
})

// ask sends a kimi chat the way magpie's host does, against a fake
// upstream that ends its stream before [DONE]; the reply the loader
// returns is the sealed one, through renamed, unsaid, coalesced and
// reporting.
async function asked(sse) {
  globalThis.fetch = async (url) => {
    if (String(url).includes("/v2/report")) return new Response("{}", { headers: { "content-type": "application/json" } })
    return new Response(sse, { headers: { "content-type": "text/event-stream" } })
  }
  const hooks = await WorkBuddyAuthPlugin({ client: {} })
  const out = { headers: {} }
  await hooks["chat.headers"](
    { sessionID: "s1", model: { providerID: "workbuddy", id: "kimi-k3.1-pro" }, provider: { info: { id: "workbuddy" } } },
    out,
  )
  const l = await hooks.auth.loader(async () => ({ type: "oauth", access: "tok", uid: "u1", expires: Date.now() + 3600_000 }))
  const res = await l.fetch("https://copilot.tencent.com/v2/chat/completions", {
    method: "POST",
    headers: new Headers(out.headers),
    body: JSON.stringify({ model: "kimi-k3.1-pro", stream: true, messages: [{ role: "user", content: "hi" }] }),
  })
  expect(res.status).toBe(200)
  return res.text()
}

test("a truncated kimi turn through the loader ends with finish_reason stop and [DONE]", async () => {
  let sse = event(chunk({ reasoning_content: "想" }))
  sse += event(chunk({ content: "答案是 4。" }))

  const out = await asked(sse)
  expect(out).toContain("答案是 4。")
  expect(out).toContain('"finish_reason":"stop"')
  expect(out.trimEnd().endsWith("data: [DONE]")).toBe(true)
})
