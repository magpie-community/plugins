// DeepSeek's closing tags left of a tool call (Barrierml, plugins#2381):
// www.workbuddy.ai's deepseek-v4.1-flash-sg answered a chat that offered
// tools with a reply whose whole content was the last two closing lines of
// DeepSeek's text markup, finish_reason "stop" and no tool_calls. Relayed as
// text, the agent took it for the answer and the turn ended. The lines are
// dropped, and a reply left with nothing visible and no call ends as the
// contract's cut-short error, which magpie asks again on (cutWords).
import { expect, test } from "bun:test"
import { WorkBuddyAIAuthPlugin, WorkBuddyAuthPlugin, _internal } from "./index.mjs"

// the issue's literal bytes: U+FF5C FULLWIDTH VERTICAL LINE, two around
// DSML, a space before the tag's name; and the one-bar form
const TWO = "</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>"
const ONE = "</｜DSML｜ invoke>\n</｜DSML｜ calls>"
expect(TWO).toBe("</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>")

// magpie's cutWords (internal/gateway/routing.go), the words it reads a
// plugin's cut-short error by
const cutWords = /tool call, written as text, was cut short|native tool call has no name; it is not sent on as a tool/i

const MODEL = "deepseek-v4.1-flash-sg"
const chunk = (delta, finish = "", usage) =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: MODEL, choices: [{ index: 0, delta: { content: "", tool_calls: [], ...delta }, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`
const usage = { prompt_tokens: 9000, completion_tokens: 17, total_tokens: 9017 }
const TOOLS = [{ type: "function", function: { name: "exec_command", parameters: { type: "object", properties: { cmd: { type: "string" } } } } }]

function streamOf(text, cuts) {
  const b = new TextEncoder().encode(text)
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < b.length; i += cuts) c.enqueue(b.slice(i, i + cuts))
      c.close()
    },
  })
}

async function through(upstream, { cuts = 1 << 20, tools = TOOLS, stream = true, plugin = WorkBuddyAIAuthPlugin, host = "www.workbuddy.ai" } = {}) {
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
      body: JSON.stringify({ model: MODEL, stream, messages: [{ role: "user", content: "list the files" }], ...(tools ? { tools } : {}) }),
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
const contentOf = (out) =>
  events(out)
    .map((v) => v.choices?.[0]?.delta?.content ?? "")
    .join("")
const finishOf = (out) =>
  events(out)
    .map((v) => v.choices?.[0]?.finish_reason)
    .filter((f) => f)
    .at(-1)

// how the residue may arrive: whole in one delta, a line a delta, and cut
// inside a tag, between its bars
const deltasOf = (residue) => [
  ["in one delta", [residue]],
  ["a line a delta", residue.split(/(?<=\n)/)],
  ["cut inside a tag", [residue.slice(0, 3), residue.slice(3, 9), residue.slice(9, 20), residue.slice(20)]],
  ["a character a delta", [...residue]],
]

for (const [form, residue] of [
  ["two bars", TWO],
  ["one bar", ONE],
]) {
  for (const [how, parts] of deltasOf(residue)) {
    for (const cuts of [7, 1 << 20]) {
      const where = `${form}, ${how}, ${cuts > 7 ? "whole" : "bytes cut"}`
      test(`a reply that is only the residue ends as cut short (${where})`, async () => {
        const upstream =
          chunk({ role: "assistant", reasoning_content: "" }) +
          chunk({ reasoning_content: "I should list the files." }) +
          parts.map((p) => chunk({ content: p })).join("") +
          chunk({}, "stop", usage) +
          "data: [DONE]\n\n"
        const { status, text } = await through(upstream, { cuts })
        expect(status).toBe(200)
        expect(text).not.toContain("DSML")
        const err = events(text).find((v) => v.error)
        expect(err).toBeTruthy()
        expect(err.error.status).toBe(502)
        expect(err.error.message).toMatch(cutWords)
        expect(err.error.message).toStartWith("WorkBuddy AI: ")
        // the reasoning went as it came; no finish says the turn is done
        expect(events(text).map((v) => v.choices?.[0]?.delta?.reasoning_content ?? "").join("")).toBe("I should list the files.")
        expect(finishOf(text)).toBeUndefined()
        expect(text.endsWith("data: [DONE]\n\n")).toBe(true)
      })

      test(`the residue's lines are dropped and the text around them kept (${where})`, async () => {
        const said = "Let me look.\n"
        const upstream =
          chunk({ role: "assistant" }) +
          chunk({ content: said }) +
          parts.map((p) => chunk({ content: p })).join("") +
          chunk({ content: "\nDone." }) +
          chunk({}, "stop", usage) +
          "data: [DONE]\n\n"
        const { text } = await through(upstream, { cuts })
        expect(contentOf(text)).toBe("Let me look.\nDone.")
        expect(events(text).some((v) => v.error)).toBe(false)
        expect(finishOf(text)).toBe("stop")
      })
    }
  }
}

test("residue beside a real tool call: the tags go, the call and its finish stay", async () => {
  const call = { index: 0, id: "call_1", type: "function", function: { name: "exec_command", arguments: '{"cmd":"ls -la"}' } }
  const upstream = chunk({ role: "assistant" }) + chunk({ tool_calls: [call] }) + chunk({ content: TWO }) + chunk({}, "tool_calls", usage) + "data: [DONE]\n\n"
  const { text } = await through(upstream)
  expect(text).not.toContain("DSML")
  expect(events(text).some((v) => v.error)).toBe(false)
  expect(events(text).flatMap((v) => v.choices?.[0]?.delta?.tool_calls ?? []).map((c) => c.function.name)).toEqual(["exec_command"])
  expect(finishOf(text)).toBe("tool_calls")
})

test("prose that quotes a closing tag on a line of its own words goes byte for byte", async () => {
  const said = "DeepSeek ends a call with </｜｜DSML｜｜ invoke> and then\n</｜DSML｜calls> closes the block.\n<div>ok</div>"
  const upstream = chunk({ role: "assistant" }) + [...said].map((c) => chunk({ content: c })).join("") + chunk({}, "stop", usage) + "data: [DONE]\n\n"
  const { text } = await through(upstream, { cuts: 7 })
  expect(contentOf(text)).toBe(said)
  expect(finishOf(text)).toBe("stop")
})

test("a chat that offered no tools goes as it came, residue and all", async () => {
  const upstream = chunk({ role: "assistant" }) + chunk({ content: TWO }) + chunk({}, "stop", usage) + "data: [DONE]\n\n"
  const { text } = await through(upstream, { tools: null })
  expect(contentOf(text)).toBe(TWO)
  expect(events(text).some((v) => v.error)).toBe(false)
  expect(finishOf(text)).toBe("stop")
})

test("a reply that says nothing at all is not taken for residue", async () => {
  const upstream = chunk({ role: "assistant" }) + chunk({ content: "\n" }) + chunk({}, "stop", usage) + "data: [DONE]\n\n"
  const { text } = await through(upstream)
  expect(events(text).some((v) => v.error)).toBe(false)
  expect(contentOf(text)).toBe("\n")
  expect(finishOf(text)).toBe("stop")
})

test("a stream that ends without a finish or [DONE] is judged at its end", async () => {
  const upstream = chunk({ role: "assistant" }) + chunk({ content: ONE })
  const { text } = await through(upstream, { cuts: 5 })
  expect(text).not.toContain("DSML")
  expect(events(text).find((v) => v.error)?.error.message).toMatch(cutWords)
})

test("copilot.tencent.com's WorkBuddy says its own name in the error", async () => {
  const upstream = chunk({ role: "assistant" }) + chunk({ content: TWO }) + chunk({}, "stop") + "data: [DONE]\n\n"
  const { text } = await through(upstream, { plugin: WorkBuddyAuthPlugin, host: "copilot.tencent.com" })
  expect(events(text).find((v) => v.error)?.error.message).toStartWith("WorkBuddy: ")
})

const whole = (content, extra = {}) =>
  JSON.stringify({ id: "c1", object: "chat.completion", model: MODEL, choices: [{ index: 0, message: { role: "assistant", content, ...extra }, finish_reason: "stop" }], usage })

test("a JSON answer that is only the residue is a 502 with the cut-short words", async () => {
  for (const r of [TWO, ONE, "\n" + TWO + "\n"]) {
    const { status, text } = await through(whole(r), { stream: false })
    expect(status).toBe(502)
    const v = JSON.parse(text)
    expect(v.error.message).toMatch(cutWords)
    expect(v.error.status).toBe(502)
  }
})

test("a JSON answer with text keeps the text and loses the residue", async () => {
  const { status, text } = await through(whole("Here you go.\n" + TWO), { stream: false })
  expect(status).toBe(200)
  expect(JSON.parse(text).choices[0].message.content).toBe("Here you go.\n")
})

test("a JSON answer with a real call keeps it", async () => {
  const calls = [{ id: "call_1", type: "function", function: { name: "exec_command", arguments: "{}" } }]
  const { status, text } = await through(whole(TWO, { tool_calls: calls }), { stream: false })
  expect(status).toBe(200)
  const m = JSON.parse(text).choices[0].message
  expect(m.tool_calls).toEqual(calls)
  expect(m.content).not.toContain("DSML")
})

test("dsmlText holds a line only while it may still be residue", () => {
  const t = _internal.dsmlText()
  expect(t.push("Hi <")).toBe("Hi <")
  expect(t.push("\n</")).toBe("\n")
  expect(t.push("｜｜DSML｜｜ in")).toBe("")
  expect(t.push("voke> trailing words")).toBe("</｜｜DSML｜｜ invoke> trailing words")
  expect(t.push("\n</｜DSML｜calls>")).toBe("\n")
  expect(t.end()).toBe("")
  expect(t.st.dropped).toBe(1)
})
