// WorkBuddy's DeepSeek-family endpoints (copilot.tencent.com's deepseek-v4.1-flash
// and www.workbuddy.ai's deepseek-v4.1-flash-sg) intermittently echo the turn's
// reasoning_content verbatim (or twice) at the start of content, sometimes glued
// directly onto the real reply with no separator.
import { expect, test } from "bun:test"
import { WorkBuddyAIAuthPlugin, WorkBuddyAuthPlugin, _internal } from "./index.mjs"

const MODEL = "deepseek-v4.1-flash-sg"
const REASONING = "Interesting findings: 18:07:56 bugcheck 0x119. Let me check the WER report."
const ANSWER = "机器是 18:07:56 发生 bugcheck 0x119 后重启的，我来查 WER 报告。"

const chunk = (delta, finish = "", usage) =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: MODEL, choices: [{ index: 0, delta: { content: "", tool_calls: [], ...delta }, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`
const usage = { prompt_tokens: 90000, completion_tokens: 200, total_tokens: 90200 }

function streamOf(text, cuts) {
  const b = new TextEncoder().encode(text)
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < b.length; i += cuts) c.enqueue(b.slice(i, i + cuts))
      c.close()
    },
  })
}

async function through(upstream, { cuts = 1 << 20, stream = true, plugin = WorkBuddyAIAuthPlugin, host = "www.workbuddy.ai", model = MODEL } = {}) {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes("/chat/completions")) {
      return stream
        ? new Response(streamOf(upstream, cuts), { headers: { "content-type": "text/event-stream" } })
        : new Response(upstream, { headers: { "content-type": "application/json" } })
    }
    return new Response("{}", { headers: { "content-type": "application/json" } })
  }
  try {
    const hooks = await plugin({ client: {} })
    const loader = await hooks.auth.loader(async () => ({ type: "oauth", access: "access", uid: "uid", expires: Date.now() + 3600_000 }))
    const res = await loader.fetch(`https://${host}/v2/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model, stream, messages: [{ role: "user", content: "check crash" }] }),
    })
    return { status: res.status, text: await res.text() }
  } finally {
    globalThis.fetch = realFetch
  }
}

const events = (out) =>
  out
    .split("\n\n")
    .filter((e) => e.startsWith("data: {"))
    .map((e) => JSON.parse(e.slice(6)))
const contentOf = (out) => events(out).map((v) => v.choices?.[0]?.delta?.content ?? "").join("")
const reasoningOf = (out) => events(out).map((v) => v.choices?.[0]?.delta?.reasoning_content ?? "").join("")

const splits = (s) => [
  ["in one delta", [s]],
  ["mid-text split", [s.slice(0, 11), s.slice(11, 47), s.slice(47)]],
  ["a character a delta", [...s]],
]

for (const [how, parts] of splits(REASONING + ANSWER)) {
  for (const cuts of [13, 1 << 20]) {
    test(`strips echoed reasoning prefix glued onto real answer (${how}, ${cuts > 13 ? "whole" : "bytes cut"})`, async () => {
      const upstream =
        chunk({ role: "assistant", reasoning_content: REASONING.slice(0, 20) }) +
        chunk({ reasoning_content: REASONING.slice(20) }) +
        parts.map((p) => chunk({ content: p })).join("") +
        chunk({}, "stop", usage) +
        "data: [DONE]\n\n"
      const { status, text } = await through(upstream, { cuts })
      expect(status).toBe(200)
      expect(reasoningOf(text)).toBe(REASONING)
      expect(contentOf(text)).toBe(ANSWER)
    })
  }
}

test("drops exact verbatim and doubled reasoning echoes while preserving tool calls", async () => {
  for (const echoed of [REASONING, REASONING + REASONING, `\n  ${REASONING}\n`]) {
    const upstream =
      chunk({ role: "assistant", reasoning_content: REASONING }) +
      chunk({ content: echoed }) +
      chunk({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "ctx_execute", arguments: '{"cmd":"ls"}' } }] }) +
      chunk({}, "tool_calls", usage) +
      "data: [DONE]\n\n"
    const { status, text } = await through(upstream, { plugin: WorkBuddyAuthPlugin, host: "copilot.tencent.com", model: "deepseek-v4.1-flash" })
    expect(status).toBe(200)
    expect(reasoningOf(text)).toBe(REASONING)
    expect(contentOf(text)).toBe("")
    expect(events(text).some((v) => v.choices?.[0]?.delta?.tool_calls?.[0]?.id === "call_1")).toBe(true)
  }
})

test("non-streaming JSON strips echoed reasoning prefix and leaves clean answers untouched", async () => {
  const leaked = JSON.stringify({
    id: "c1",
    object: "chat.completion",
    model: MODEL,
    choices: [{ index: 0, message: { role: "assistant", reasoning_content: REASONING, content: REASONING + ANSWER }, finish_reason: "stop" }],
    usage,
  })
  const res1 = await through(leaked, { stream: false })
  expect(res1.status).toBe(200)
  expect(JSON.parse(res1.text).choices[0].message.content).toBe(ANSWER)

  const clean = JSON.stringify({
    id: "c2",
    object: "chat.completion",
    model: MODEL,
    choices: [{ index: 0, message: { role: "assistant", reasoning_content: REASONING, content: ANSWER }, finish_reason: "stop" }],
    usage,
  })
  const res2 = await through(clean, { stream: false })
  expect(JSON.parse(res2.text).choices[0].message.content).toBe(ANSWER)
})

test("echoText flushes normal replies immediately, preserves partial prefixes on end, and ignores short reasoning", () => {
  const normal = _internal.echoText()
  normal.reason(REASONING)
  expect(normal.push("  Normal reply")).toBe("  Normal reply")
  expect(normal.push(" continues")).toBe(" continues")
  expect(normal.end()).toBe("")

  // A short real reply that happens to be a strict prefix of reasoning must not be dropped at stream end
  const partial = _internal.echoText()
  partial.reason(REASONING)
  expect(partial.push("Interesting findings")).toBe("")
  expect(partial.end()).toBe("Interesting findings")

  // Reasoning shorter than 16 chars is left untouched
  const tiny = _internal.echoText()
  tiny.reason("OK")
  expect(tiny.push("OK, checking now.")).toBe("OK, checking now.")
  expect(tiny.end()).toBe("")
})
