// Gemini 4 on Devin names a tool call " mcp__example__get_item" now and
// then (jjaychen1e, #3002). The agent knows no such tool,
// and the call stays in the conversation, where Devin answers every later
// request that holds it with a 400. A name comes in trimmed, and one
// already in a conversation goes out as a name the vendor takes.
import { afterEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const { PB, frame, fields, build, buildMessages, v2Chat, complete, completeMessages, devinLanguage } = _internal
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))
const enc = new TextEncoder()
const dec = new TextDecoder()

const BAD = " mcp__example__get_item" // the reporter's literal name
const GOOD = "mcp__example__get_item"

// ---- the reply ---------------------------------------------------------------

const call = (id, name, args) => new PB().bytes(6, new PB().str(1, id).str(2, name).str(3, args)).done()
const text = (s) => new PB().str(3, s).done()
const stop = new PB().varint(5, 10).bytes(7, new PB().varint(2, 10).varint(3, 5).done()).done()
const reply = (...msgs) => {
  const tail = new Uint8Array(7)
  tail[0] = 2
  new DataView(tail.buffer).setUint32(1, 2)
  tail.set(enc.encode("{}"), 5)
  return new Response(new Blob([...[...msgs, stop].map(frame), tail]))
}
const account = { key: "k", server: "https://devin.test", families: _internal.familiesOf(_internal.SNAPSHOT) }
const events = (body) => body.split("\n").filter((l) => l.startsWith("data: ")).map((l) => (l === "data: [DONE]" ? "[DONE]" : JSON.parse(l.slice(6))))

// made is each call a client is given, [name, arguments], and how the turn
// ended, for each way a reply goes out.
const surfaces = {
  "chat, whole": async (res) => {
    globalThis.fetch = async () => res
    const { choices } = await (await complete(account, { model: "swe-2", messages: [{ role: "user", content: "hi" }] })).json()
    return { made: (choices[0].message.tool_calls ?? []).map((c) => [c.function.name, c.function.arguments]), end: choices[0].finish_reason }
  },
  "chat, streamed": async (res) => {
    globalThis.fetch = async () => res
    const out = events(await (await complete(account, { model: "swe-2", stream: true, messages: [{ role: "user", content: "hi" }] })).text())
    const made = []
    for (const c of out.flatMap((e) => e.choices?.[0]?.delta?.tool_calls ?? [])) {
      made[c.index] ??= ["", ""]
      made[c.index][0] += c.function?.name ?? ""
      made[c.index][1] += c.function?.arguments ?? ""
    }
    return { made, end: out.findLast((e) => e.choices?.[0]?.finish_reason)?.choices[0].finish_reason }
  },
  "Messages, whole": async (res) => {
    globalThis.fetch = async () => res
    const m = await (await completeMessages(account, { model: "swe-2", messages: [{ role: "user", content: "hi" }] })).json()
    return { made: m.content.filter((b) => b.type === "tool_use").map((b) => [b.name, JSON.stringify(b.input)]), end: m.stop_reason }
  },
  "Messages, streamed": async (res) => {
    globalThis.fetch = async () => res
    const out = events(await (await completeMessages(account, { model: "swe-2", stream: true, messages: [{ role: "user", content: "hi" }] })).text())
    const made = new Map()
    for (const e of out) {
      if (e.content_block?.type === "tool_use") made.set(e.index, [e.content_block.name, ""])
      if (e.delta?.type === "input_json_delta") made.get(e.index)[1] += e.delta.partial_json
    }
    return { made: [...made.values()], end: out.findLast((e) => e.type === "message_delta")?.delta.stop_reason }
  },
  "OpenCode 2": async (res) => {
    globalThis.fetch = async (url) => (String(url).includes("GetCliModelConfigs") ? new Response(new PB().bytes(1, new PB().str(22, "swe-2").varint(5, 1)).done()) : res)
    const { stream } = await devinLanguage("swe-2", async () => ({ type: "api", key: "k", metadata: {} })).doStream({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] })
    const out = await Array.fromAsync(stream)
    return { made: out.filter((e) => e.type === "tool-call").map((e) => [e.toolName, e.input]), end: out.find((e) => e.type === "finish")?.finishReason.unified }
  },
}

for (const [way, ask] of Object.entries(surfaces)) {
  test(`a call's name comes in without the white space round it (${way})`, async () => {
    const got = await ask(reply(call("call_1", BAD, '{"id":"SY'), call("", "", 'N-1"}'), call("call_2", "Read\n", '{"path":"a"}')))
    expect(got.made).toEqual([[GOOD, '{"id":"SYN-1"}'], ["Read", '{"path":"a"}']])
    expect(got.end).toMatch(/^tool[_-](calls|use)$/)
  })

  test(`a name of white space alone is no call, and its arguments are nobody's (${way})`, async () => {
    const got = await ask(reply(text("Looking."), call("call_1", "Read", '{"path":"a"}'), call("call_2", " \n", '{"le'), call("", "", 'ak":1}'), call("call_3", "Glob", '{"pattern":'), call("", "", '"b"}')))
    expect(got.made).toEqual([["Read", '{"path":"a"}'], ["Glob", '{"pattern":"b"}']])
    expect(got.end).toMatch(/^tool[_-](calls|use)$/)
  })
}

const NAMELESS = "the model called a tool without naming it, so no tool ran"

test("a turn whose only call has no name is an error to ask again on, not an empty reply that finished", async () => {
  for (const [id, name] of [["call_1", "  "], ["call_1", ""], ["", "\t"]]) {
    for (const answer of [complete, completeMessages]) {
      for (const stream of [false, true]) {
        globalThis.fetch = async () => reply(call(id, name, '{"id":1}'))
        const res = await answer(account, { model: "swe-2", stream, messages: [{ role: "user", content: "hi" }] })
        expect(res.status).toBe(502)
        expect((await res.json()).error.message).toBe(NAMELESS)
      }
    }
  }
})

test("a turn that said something and then made a call with no name says so", async () => {
  const { DevinAuthPlugin } = await import("./index.mjs")
  const opts = await (await DevinAuthPlugin()).auth.loader(async () => ({ type: "api", key: "k", metadata: {} }))
  const ask = async (headers, path = "chat/completions") => {
    globalThis.fetch = async () => reply(text("Looking it up."), call("call_1", " ", '{"id":1}'))
    const res = await opts.fetch(`https://devin.test/v1/${path}`, { method: "POST", headers, body: JSON.stringify({ model: "swe-2", stream: true, messages: [{ role: "user", content: "hi" }] }) })
    return events(await res.text())
  }
  // a Chat client keeps the words, and the turn ends with a note
  let out = await ask({ "x-magpie-caller-api": "chat" })
  expect(out.map((e) => e.choices?.[0]?.delta?.content ?? "").join("")).toBe("Looking it up.\n\n(The model called a tool without naming it, so no tool ran. Ask again to continue.)")
  expect(out.at(-2).choices[0].finish_reason).toBe("stop")
  expect(out.at(-1)).toBe("[DONE]")
  // Claude Code, Codex and Gemini CLI ask again on an error (#2685)
  for (const api of ["anthropic", "responses", "gemini"]) {
    out = await ask({ "x-magpie-caller-api": api })
    expect(out.at(-1)).toEqual({ error: { message: NAMELESS, code: 502 } })
    expect(out.some((e) => e.choices?.[0]?.finish_reason)).toBe(false)
  }
  out = await ask({}, "messages")
  expect(out.at(-1)).toEqual({ type: "error", error: { type: "api_error", message: NAMELESS } })
  // a whole reply is a 502
  for (const answer of [complete, completeMessages]) {
    globalThis.fetch = async () => reply(text("Looking it up."), call("call_1", " ", '{"id":1}'))
    expect((await answer(account, { model: "swe-2", messages: [{ role: "user", content: "hi" }] })).status).toBe(502)
  }
})

// ---- the conversation ----------------------------------------------------------

const SWE = "swe-2-high"
const CLAUDE = "claude-sonnet-5-medium"
const GEMINI = "gemini-3-8-flash-medium"
const schema = { type: "object", properties: { id: { type: "string" } } }

// each path's request of a conversation: the user asks, each of names is
// called (call_0, call_1, …) and answered, and the tools offered
const paths = {
  chat: (names, tools, uid) =>
    build({
      messages: [
        { role: "user", content: "go" },
        ...names.flatMap((name, i) => [
          { role: "assistant", content: null, tool_calls: [{ id: `call_${i}`, type: "function", function: { name, arguments: '{"id":"1"}' } }] },
          { role: "tool", tool_call_id: `call_${i}`, content: `result ${i}` },
        ]),
      ],
      tools: tools.map((name) => ({ type: "function", function: { name, description: "a tool", parameters: schema } })),
    }, uid, "k"),
  Messages: (names, tools, uid) =>
    buildMessages({
      messages: [
        { role: "user", content: "go" },
        ...names.flatMap((name, i) => [
          { role: "assistant", content: [{ type: "tool_use", id: `call_${i}`, name, input: { id: "1" } }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: `call_${i}`, content: `result ${i}` }] },
        ]),
      ],
      tools: tools.map((name) => ({ name, description: "a tool", input_schema: schema })),
    }, uid, "k"),
  "OpenCode 2": (names, tools, uid) =>
    build(v2Chat({
      prompt: [
        { role: "user", content: [{ type: "text", text: "go" }] },
        ...names.flatMap((toolName, i) => [
          { role: "assistant", content: [{ type: "tool-call", toolCallId: `call_${i}`, toolName, input: { id: "1" } }] },
          { role: "tool", content: [{ type: "tool-result", toolCallId: `call_${i}`, toolName, output: { type: "text", value: `result ${i}` } }] },
        ]),
      ],
      tools: tools.map((name) => ({ type: "function", name, description: "a tool", inputSchema: schema })),
    }, "m"), uid, "k"),
}

// sent is what a request carries: each call's name, each result by the
// call it answers, and the names of the tools offered
const sent = (bytes) => {
  const out = { calls: [], results: [], tools: [] }
  for (const f of fields(bytes)) {
    if (f.num === 10) out.tools.push(dec.decode(fields(f.data).find((g) => g.num === 1).data))
    if (f.num !== 3 || f.wire !== 2) continue
    const at = [...fields(f.data)]
    const str = (n) => dec.decode(at.find((g) => g.num === n)?.data ?? new Uint8Array())
    for (const c of at.filter((g) => g.num === 6)) {
      const [id, name] = [1, 2].map((n) => dec.decode(fields(c.data).find((g) => g.num === n)?.data ?? new Uint8Array()))
      out.calls.push(`${id} ${name}`)
    }
    if (str(7)) out.results.push(`${str(7)} ${str(3)}`)
  }
  return out
}

for (const [path, request] of Object.entries(paths)) {
  test(`a conversation that holds a name with white space round it goes on (${path})`, () => {
    for (const uid of [SWE, CLAUDE, GEMINI]) {
      const got = sent(request([BAD, "Read", "Read \n"], [GOOD, "Read"], uid))
      expect(got.calls).toEqual([`call_0 ${GOOD}`, "call_1 Read", "call_2 Read"])
      expect(got.results).toEqual(["call_0 result 0", "call_1 result 1", "call_2 result 2"])
      expect(got.tools).toEqual([GOOD, "Read"]) // no tool of the bad name beside them
      // no longer offered: the trimmed name still, and one stub tool of it
      expect(sent(request([BAD, GOOD], ["Read"], uid)).tools).toEqual(["Read", GOOD])
    }
  })

  test(`a name no vendor takes goes out as one they all take, the same every turn (${path})`, () => {
    const bad = ["read file()", "1_tool!", "   ", "中文", "__ .", "x".repeat(200), "a b"]
    for (const uid of [SWE, CLAUDE, GEMINI]) {
      const got = sent(request(bad, ["Read", "read_file", "a_b"], uid))
      const names = got.calls.map((c) => c.split(" ").slice(1).join(" "))
      expect(names.length).toBe(bad.length)
      for (const n of names) expect(n).toMatch(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
      expect(new Set([...names, "Read", "read_file", "a_b"]).size).toBe(bad.length + 3) // each its own, none an offered tool's
      expect(got.results).toEqual(bad.map((_, i) => `call_${i} result ${i}`))
      expect(got.tools).toEqual(["Read", "read_file", "a_b", ...names])
      // a turn later, with other tools offered, the same names
      const later = sent(request([...bad, "Read"], ["Read", "Write"], uid))
      expect(later.calls.slice(0, bad.length)).toEqual(got.calls)
      // an offered tool that has the very name made is not called in its place
      const taken = sent(request(["read file()"], [names[0]], uid)).calls[0].slice("call_0 ".length)
      expect(taken).not.toBe(names[0])
      expect(taken).toMatch(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
    }
  })

  test(`a name each vendor takes goes as it is (${path})`, () => {
    const long = "mcp__plugin_" + "x".repeat(60) // 72 characters, which Claude takes
    const names = ["Read", "mcp__example__get-item", "_private", "a".repeat(64)]
    for (const uid of [SWE, CLAUDE, GEMINI]) expect(sent(request(names, ["Read"], uid)).calls).toEqual(names.map((n, i) => `call_${i} ${n}`))
    expect(sent(request([long], [], CLAUDE)).calls).toEqual([`call_0 ${long}`])
    expect(sent(request(["default_api:run.it"], [], GEMINI)).calls).toEqual(["call_0 default_api:run.it"])
    // an offered tool's name is the client's to choose
    expect(sent(request([long, "a.b"], [long, "a.b"], SWE)).calls).toEqual([`call_0 ${long}`, "call_1 a.b"])
  })
}

test("a call with no name at all doesn't fail the request", () => {
  for (const uid of [SWE, CLAUDE, GEMINI]) {
    for (const name of [undefined, null, "", 7]) {
      for (const path of ["chat", "OpenCode 2"]) {
        const got = sent(paths[path]([name, "Read"], ["Read"], uid))
        expect(got.calls[0]).toMatch(/^call_0 tool_[a-z0-9_]+$/)
        expect(got.calls[1]).toBe("call_1 Read")
        expect(got.results).toEqual(["call_0 result 0", "call_1 result 1"])
      }
      expect(sent(paths.Messages([name, "Read"], ["Read"], uid)).calls.at(-1)).toBe("call_1 Read")
    }
  }
})

test("a Gemini step's thought signature stays with its call when the name is mended", () => {
  const request = (name) =>
    build({
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: null, tool_calls: [{ id: "call_0", type: "function", function: { name, arguments: "{}" }, extra_content: { google: { thought_signature: "SIG" } } }] },
        { role: "tool", tool_call_id: "call_0", content: "done" },
      ],
      tools: [{ type: "function", function: { name: GOOD, parameters: schema } }],
    }, GEMINI, "k")
  // all but the metadata and each message's random id
  const bare = (bytes) => [...fields(bytes)].filter((f) => f.num !== 1).map((f) => (f.num === 3 ? [...fields(f.data)].filter((g) => g.num !== 1).map((g) => [g.num, g.data ? dec.decode(g.data) : g.n]) : [f.num, f.data ? dec.decode(f.data) : f.n]))
  expect(JSON.stringify(bare(request(BAD)))).toContain('[12,"SIG"]')
  expect(bare(request(BAD))).toEqual(bare(request(GOOD)))
})
