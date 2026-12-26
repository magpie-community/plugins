// A Go reply Command Code stops sending before its finish line (#91): a
// streamed one that said something ends cut short, with a note, instead of
// failing the turn; one that said nothing, or a non-streamed one, is a 502.
import { afterEach, expect, test } from "bun:test"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
})

const NOTE = "(The reply was cut short: Command Code closed the stream before it finished. Ask again to go on.)"

async function ask(lines, stream, headers = {}) {
  globalThis.fetch = async (url) => {
    if (new URL(String(url)).pathname === "/v1/generate") return new Response(lines.map((l) => JSON.stringify(l)).join("\n") + "\n")
    return new Response("", { status: 404 })
  }
  const hooks = await CommandCodePlugin()
  const opts = await hooks.auth.loader(async () => ({ type: "api", key: "go-key", metadata: { plan: "Go" } }))
  const res = await opts.fetch("https://api.commandcode.ai/provider/v1/chat/completions", {
    method: "POST",
    headers,
    body: JSON.stringify({ model: "deepseek/deepseek-v4-pro", stream, messages: [{ role: "user", content: "hi" }] }),
  })
  return { status: res.status, text: await res.text() }
}

const frames = (text) =>
  text.split("\n\n").filter((f) => f.startsWith("data: ")).map((f) => (f === "data: [DONE]" ? "[DONE]" : JSON.parse(f.slice(6))))

test("a streamed reply cut short after its text ends with the note, a stop and [DONE]", async () => {
  const r = await ask([{ type: "reasoning-delta", text: "thinking" }, { type: "text-delta", text: "Half an ans" }], true)
  expect(r.status).toBe(200)
  const f = frames(r.text)
  expect(f.at(-1)).toBe("[DONE]")
  expect(f.some((x) => x.error)).toBe(false)
  expect(f.map((x) => x.choices?.[0]?.delta?.content ?? "").join("")).toBe("Half an ans\n\n" + NOTE)
  expect(f.at(-2).choices[0].finish_reason).toBe("stop")
})

test("a streamed reply cut short after a whole tool call finishes as tool_calls", async () => {
  const r = await ask([{ type: "tool-call", toolCallId: "c1", toolName: "read", input: { path: "a" } }], true)
  const f = frames(r.text)
  expect(f.at(-1)).toBe("[DONE]")
  expect(f.at(-2).choices[0].finish_reason).toBe("tool_calls")
  expect(f.flatMap((x) => x.choices?.[0]?.delta?.tool_calls ?? []).map((c) => c.function.name)).toEqual(["read"])
})

test("a reply cut short with only reasoning says the note without a blank line before it", async () => {
  const f = frames((await ask([{ type: "reasoning-delta", text: "hm" }], true)).text)
  expect(f.map((x) => x.choices?.[0]?.delta?.content ?? "").join("")).toBe(NOTE)
})

test("a reply cut short before saying anything, or not streamed, is still a 502", async () => {
  const none = await ask([{ type: "start" }], true)
  expect(none.status).toBe(502)
  const whole = await ask([{ type: "text-delta", text: "Half" }], false)
  expect(whole.status).toBe(502)
  expect(JSON.parse(whole.text).error.message).toBe("the reply ended before it was complete")
})

// #2685: the note and a stop are for a client that speaks Chat. Claude Code
// and Codex, whose request magpie made over into a Chat one, end the turn on
// them; an error they ask again on.
test("a reply cut short is an error for an agent that speaks another API", async () => {
  for (const api of ["anthropic", "responses", "gemini"]) {
    const said = { "x-magpie-caller-api": api }
    for (const lines of [[{ type: "text-delta", text: "Half an ans" }], [{ type: "reasoning-delta", text: "hm" }]]) {
      const f = frames((await ask(lines, true, said)).text)
      expect(f.at(-1).error?.message).toBe("the reply ended before it was complete")
      expect(f.some((x) => x.choices?.[0]?.finish_reason)).toBe(false)
      expect(JSON.stringify(f)).not.toContain("cut short")
    }
    // a tool call comes whole, so the agent runs it and goes on by itself
    const f = frames((await ask([{ type: "tool-call", toolCallId: "c1", toolName: "read", input: { path: "a" } }], true, said)).text)
    expect(f.at(-2).choices[0].finish_reason).toBe("tool_calls")
  }
  const chat = frames((await ask([{ type: "text-delta", text: "Half" }], true, { "x-magpie-caller-api": "chat" })).text)
  expect(chat.at(-2).choices[0].finish_reason).toBe("stop")
})

// Gemini names a call " read" now and then, which no agent has (#3002).
test("a call's name comes in without the white space round it, streamed or not", async () => {
  const lines = [{ type: "tool-call", toolCallId: "c1", toolName: " mcp__example__get_item\n", input: { path: " a " } }, { type: "finish", finishReason: "tool-calls" }]
  const calls = frames((await ask(lines, true)).text).flatMap((x) => x.choices?.[0]?.delta?.tool_calls ?? [])
  const whole = JSON.parse((await ask(lines, false)).text).choices[0].message.tool_calls
  for (const c of [calls, whole]) expect(c.map((x) => [x.id, x.function.name, x.function.arguments])).toEqual([["c1", "mcp__example__get_item", '{"path":" a "}']])
})
