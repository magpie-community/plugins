// A Gemini step's thought signature travels in the client's own history
// (plugins#1769, Darkatse): on chat completions it goes to the client on
// the step's first call as extra_content.google.thought_signature, where
// Google's OpenAI-compatible API gives it and magpie's gateway reads it,
// and comes back from there to Devin. The in-memory map (thoughts) was
// all the plugin had: after magpie restarted, or after a routing group
// fell over to another provider for some steps, Devin's Gemini models
// went back unsigned and answered deep in a tool loop with usage and
// nothing else (502 "an empty reply").
// testdata/gemini-tool-reply.bin is gemini-tool-reply's real reply from
// gemini-4-hydrogen-medium (see gemini-thought.test.mjs): one call to
// exec, its signature in a frame after the call.
import { afterEach, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { gunzipSync } from "node:zlib"
import { _internal } from "./index.mjs"

const { PB, frame, fields, build, complete, familiesOf, SNAPSHOT } = _internal
const dec = new TextDecoder()
const enc = new TextEncoder()
const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.forgetThoughts()
})

const captured = await readFile(new URL("./testdata/gemini-tool-reply.bin", import.meta.url))
const SIG = "AY89a1+u1EAPOiO7CmhB"
const CALL = "call_11646388125050983982"
const UID = "gemini-4-hydrogen-medium"
const hydrogen = { uid: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", aliases: [], models: ["low", "medium", "high"].map((e) => ({ id: "gemini-4-hydrogen-" + e, name: "Gemini 4 Hydrogen " + e, context: 1048576, output: 65535 })) }
const ctx = { key: "k", server: "https://devin.test", families: [...familiesOf(SNAPSHOT), hydrogen] }

// prompts is each ChatMessagePrompt a request sends, every field but its
// random id (1), with the thought it carries back named
const prompts = (body) =>
  fields(body)
    .filter((f) => f.num === 3 && f.wire === 2)
    .map((f) => {
      const p = { role: 0, calls: [], signature: null, type: null, model: null, rest: [] }
      for (const g of fields(f.data)) {
        if (g.num === 1) continue
        if (g.num === 2) p.role = g.n
        else if (g.num === 6) p.calls.push(dec.decode(fields(g.data).find((h) => h.num === 1).data))
        else if (g.num === 12) p.signature = dec.decode(g.data)
        else if (g.num === 18) p.type = dec.decode(g.data)
        else if (g.num === 22) p.model = dec.decode(g.data)
        else p.rest.push([g.num, g.wire === 2 ? dec.decode(g.data) : g.n])
      }
      return p
    })
const unframe = (body) => {
  const b = new Uint8Array(body)
  return b[0] & 1 ? new Uint8Array(gunzipSync(b.subarray(5))) : b.subarray(5)
}
const end = (obj) => {
  const b = enc.encode(JSON.stringify(obj))
  const out = new Uint8Array(5 + b.length)
  out[0] = 2
  new DataView(out.buffer).setUint32(1, b.length)
  out.set(b, 5)
  return out
}
const extraOf = (sig) => ({ google: { thought_signature: sig } })
const call = (id, cmd, sig) => ({ id, type: "function", function: { name: "exec", arguments: JSON.stringify({ command: cmd }) }, ...(sig ? { extra_content: extraOf(sig) } : {}) })

// a reply as Devin gives one: frames of text, calls (id, args), then a
// signature of type "gemini" (or the type given), then the stop
const callFrame = (id, args) => frame(new PB().bytes(6, new PB().str(1, id).str(2, "exec").str(3, args).done()).done())
const sigFrame = (sig, type = "gemini") => frame(new PB().str(10, sig).str(21, type).done())
const stopFrame = () => frame(new PB().varint(5, 10).bytes(7, new PB().varint(2, 10).varint(3, 5).done()).done())
const reply = (...frames) => () => new Response(new Blob([...frames, end({})]))

// asking answers every request with replies in turn, and keeps each
// request's prompts
const asking = (...replies) => {
  const sent = []
  globalThis.fetch = async (_url, init) => {
    sent.push(prompts(unframe(init.body)))
    return replies[Math.min(sent.length, replies.length) - 1]()
  }
  return sent
}

// chunks are a streamed reply's deltas
const chunks = async (res) =>
  (await res.text())
    .split("\n")
    .filter((l) => l.startsWith("data: {"))
    .map((l) => JSON.parse(l.slice(6)).choices[0])

const ask = (model, stream, messages = [{ role: "user", content: "cat calc.py" }]) =>
  complete(ctx, { model, reasoning_effort: "medium", stream, messages })

test("a whole Gemini reply gives its signature on its call's extra_content", async () => {
  globalThis.fetch = async () => new Response(captured)
  const msg = (await (await ask("gemini-4-hydrogen", false)).json()).choices[0].message
  expect(msg.tool_calls.length).toBe(1)
  expect(msg.tool_calls[0].id).toBe(CALL)
  expect(msg.tool_calls[0].extra_content.google.thought_signature.startsWith(SIG)).toBe(true)
})

test("the streamed delta that opens a Gemini call carries its signature, which Devin gave after it", async () => {
  globalThis.fetch = async () => new Response(captured)
  const cs = await chunks(await ask("gemini-4-hydrogen", true))
  const opens = cs.filter((c) => c.delta.tool_calls?.[0]?.id)
  expect(opens.length).toBe(1)
  expect(opens[0].delta.tool_calls[0].id).toBe(CALL)
  expect(opens[0].delta.tool_calls[0].extra_content.google.thought_signature.startsWith(SIG)).toBe(true)
  // nothing else says it, and the call's arguments still follow its opening
  expect(cs.filter((c) => JSON.stringify(c).includes(SIG.slice(0, 8))).length).toBe(1)
  const at = cs.indexOf(opens[0])
  expect(cs.slice(at + 1).some((c) => c.delta.tool_calls?.[0]?.function?.arguments)).toBe(true)
  expect(cs.at(-1).finish_reason).toBe("tool_calls")
})

// the reporter's first case: magpie restarted mid tool loop, so the
// plugin's process is new and its map empty
for (const stream of [false, true])
  test(`a fresh process signs a step from the client's history (stream ${stream})`, async () => {
    globalThis.fetch = async () => new Response(captured)
    const res = await ask("gemini-4-hydrogen", stream)
    let c
    if (stream) {
      const t = (await chunks(res)).find((x) => x.delta.tool_calls?.[0]?.id).delta.tool_calls[0]
      c = { id: t.id, type: "function", function: { name: t.function.name, arguments: '{"command":"cat calc.py"}' }, extra_content: t.extra_content }
    } else c = (await res.json()).choices[0].message.tool_calls[0]
    _internal.forgetThoughts() // the restart
    const sent = asking(reply(frame(new PB().str(3, "done").done()), stopFrame()))
    const next = await ask("gemini-4-hydrogen", false, [
      { role: "user", content: "cat calc.py" },
      { role: "assistant", content: "", tool_calls: [c] },
      { role: "tool", tool_call_id: c.id, content: "def add(a,b): return a+b" },
    ])
    expect(next.status).toBe(200)
    const a = sent[0].find((p) => p.calls.length)
    expect(a.calls).toEqual([CALL])
    expect(a.signature?.startsWith(SIG)).toBe(true)
    expect(a.type).toBe("gemini")
    expect(a.model).toBe(UID)
    expect(sent[0].filter((p) => p.signature).length).toBe(1)
  })

test("a history's extra_content reaches Devin with nothing kept in memory", () => {
  const ps = prompts(
    build(
      {
        model: "x",
        messages: [
          { role: "user", content: "go" },
          { role: "assistant", content: "", tool_calls: [call("call_1", "ls", "SIG-ONE")] },
          { role: "tool", tool_call_id: "call_1", content: "a.txt" },
        ],
      },
      "gemini-4-hydrogen-high",
      "k",
    ),
  )
  const a = ps.find((p) => p.calls.length)
  // the model is the request's: nothing noted another
  expect([a.signature, a.type, a.model]).toEqual(["SIG-ONE", "gemini", "gemini-4-hydrogen-high"])
})

// the reporter's second case: a routing group fell over to another
// provider for a step and came back; that step carries no signature
test("steps another provider answered go back unsigned beside the signed ones", () => {
  const ps = prompts(
    build(
      {
        model: "x",
        messages: [
          { role: "user", content: "go" },
          { role: "assistant", content: "", tool_calls: [call("call_1", "ls", "SIG-ONE")] },
          { role: "tool", tool_call_id: "call_1", content: "a.txt" },
          // the other provider's step, as a client keeps it
          { role: "assistant", content: "", tool_calls: [call("function-call-77", "cat a.txt")] },
          { role: "tool", tool_call_id: "function-call-77", content: "hello" },
          // and one a gateway in front of Gemini marked with Google's value
          // for a call it didn't sign
          { role: "assistant", content: "", tool_calls: [call("function-call-78", "wc a.txt", "skip_thought_signature_validator")] },
          { role: "tool", tool_call_id: "function-call-78", content: "1" },
          { role: "assistant", content: "", tool_calls: [call("call_3", "pwd", "SIG-THREE")] },
          { role: "tool", tool_call_id: "call_3", content: "/" },
        ],
      },
      UID,
      "k",
    ),
  )
  expect(ps.filter((p) => p.calls.length).map((p) => [p.calls[0], p.signature, p.type, p.model])).toEqual([
    ["call_1", "SIG-ONE", "gemini", UID],
    ["function-call-77", null, null, null],
    ["function-call-78", null, null, null],
    ["call_3", "SIG-THREE", "gemini", UID],
  ])
})

test("a parallel step's signature is on its first call only, and goes back once", async () => {
  const parallel = reply(callFrame("call_p1", '{"command":"ls"}'), callFrame("call_p2", '{"command":"pwd"}'), sigFrame("SIG-PAR"), stopFrame())
  for (const stream of [false, true]) {
    globalThis.fetch = async () => parallel()
    const res = await ask("gemini-4-hydrogen", stream)
    let calls
    if (stream) {
      calls = []
      for (const c of await chunks(res))
        for (const t of c.delta.tool_calls ?? []) {
          if (t.id) calls[t.index] = { id: t.id, type: "function", function: { name: t.function.name, arguments: "" }, ...(t.extra_content ? { extra_content: t.extra_content } : {}) }
          else calls[t.index].function.arguments += t.function.arguments
        }
    } else calls = (await res.json()).choices[0].message.tool_calls
    expect(calls.map((c) => [c.id, c.extra_content?.google?.thought_signature ?? null])).toEqual([
      ["call_p1", "SIG-PAR"],
      ["call_p2", null],
    ])
    expect(calls.map((c) => c.function.arguments)).toEqual(['{"command":"ls"}', '{"command":"pwd"}'])
    _internal.forgetThoughts()
    const ps = prompts(
      build(
        {
          model: "x",
          messages: [
            { role: "user", content: "go" },
            { role: "assistant", content: "", tool_calls: calls },
            { role: "tool", tool_call_id: "call_p1", content: "a" },
            { role: "tool", tool_call_id: "call_p2", content: "/" },
          ],
        },
        UID,
        "k",
      ),
    )
    const a = ps.filter((p) => p.calls.length)
    expect(a.length).toBe(1)
    expect([a[0].calls, a[0].signature, a[0].model]).toEqual([["call_p1", "call_p2"], "SIG-PAR", UID])
  }
})

test("a Gemini reply's text before its call is still streamed in order", async () => {
  globalThis.fetch = async () => reply(frame(new PB().str(3, "Let me look.").done()), callFrame("call_t1", '{"command":"ls"}'), frame(new PB().str(3, " ok").done()), sigFrame("SIG-T"), stopFrame())()
  const cs = await chunks(await ask("gemini-4-hydrogen", true))
  const seen = cs.map((c) => c.delta.content || (c.delta.tool_calls?.[0]?.id ? "call:" + (c.delta.tool_calls[0].extra_content?.google?.thought_signature ?? "") : c.delta.tool_calls ? "args" : c.finish_reason || "")).filter(Boolean)
  expect(seen).toEqual(["Let me look.", "call:SIG-T", "args", " ok", "tool_calls"])
})

test("a Gemini reply that gives no signature opens its call unsigned, at its end", async () => {
  globalThis.fetch = async () => reply(callFrame("call_n1", '{"command":"ls"}'), stopFrame())()
  const cs = await chunks(await ask("gemini-4-hydrogen", true))
  const open = cs.find((c) => c.delta.tool_calls?.[0]?.id).delta.tool_calls[0]
  expect(open.id).toBe("call_n1")
  expect(open.extra_content).toBeUndefined()
  expect(cs.at(-1).finish_reason).toBe("tool_calls")
})

test("the history's signature comes first; the map only tells the model that wrote it", () => {
  // the plugin noted call_1's step from gemini-4-hydrogen-medium
  const noted = async () => {
    globalThis.fetch = async () => reply(callFrame("call_1", '{"command":"ls"}'), sigFrame("SIG-KEPT"), stopFrame())()
    await (await ask("gemini-4-hydrogen", false)).json()
  }
  const next = (sig) =>
    prompts(
      build(
        {
          model: "x",
          messages: [
            { role: "user", content: "go" },
            { role: "assistant", content: "", tool_calls: [call("call_1", "ls", sig)] },
            { role: "tool", tool_call_id: "call_1", content: "a.txt" },
          ],
        },
        "gemini-4-hydrogen-high",
        "k",
      ),
    ).find((p) => p.calls.length)
  return noted().then(() => {
    // the same signature: the model the map noted it from
    let a = next("SIG-KEPT")
    expect([a.signature, a.model]).toEqual(["SIG-KEPT", UID])
    // another one in the history: the history's, to the request's model
    a = next("SIG-HISTORY")
    expect([a.signature, a.model]).toEqual(["SIG-HISTORY", "gemini-4-hydrogen-high"])
    // none in the history: the map's, as before
    a = next(undefined)
    expect([a.signature, a.model]).toEqual(["SIG-KEPT", UID])
  })
})

test("a history's signature Devin turns away is sent again once without it", async () => {
  const sent = asking(() => new Response(end({ error: { code: "invalid_argument", message: "There is an issue with this request, please try a different model." } })), reply(frame(new PB().str(3, "ok").done()), stopFrame()))
  const res = await ask("gemini-4-hydrogen", false, [
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [call("call_1", "ls", "SIG-FOREIGN")] },
    { role: "tool", tool_call_id: "call_1", content: "a.txt" },
  ])
  expect(res.status).toBe(200)
  expect(sent.length).toBe(2)
  expect(sent[0].some((p) => p.signature === "SIG-FOREIGN")).toBe(true)
  expect(sent[1].some((p) => p.signature || p.type || p.model)).toBe(false)
})

// Claude, swe-2 and every other model: unchanged
const history = (signed) => ({
  model: "x",
  messages: [
    { role: "user", content: "go" },
    { role: "assistant", content: "", reasoning_content: "look first", tool_calls: [call("call_1", "ls", signed ? "SIG-ONE" : undefined)] },
    { role: "tool", tool_call_id: "call_1", content: "a.txt" },
  ],
})
for (const uid of ["claude-opus-4-6", "swe-2-medium", "gpt-5-2-medium"])
  test(`a history's extra_content changes nothing sent to ${uid}`, () => {
    const signed = prompts(build(history(true), uid, "k"))
    expect(signed).toEqual(prompts(build(history(false), uid, "k")))
    expect(signed.some((p) => p.signature || p.type || p.model)).toBe(false)
  })

for (const model of ["swe-2", "claude-opus-4-6"])
  for (const stream of [false, true])
    test(`a ${model} reply with a signature gives no extra_content and streams as before (stream ${stream})`, async () => {
      globalThis.fetch = async () => reply(callFrame("call_s1", '{"command":"ls"}'), sigFrame("SIG-CLAUDE", "anthropic"), callFrame("call_s2", "{}"), stopFrame())()
      const res = await ask(model, stream)
      if (!stream) {
        const msg = (await res.json()).choices[0].message
        expect(msg.tool_calls.map((c) => Object.keys(c).sort())).toEqual([
          ["function", "id", "type"],
          ["function", "id", "type"],
        ])
        return
      }
      const cs = await chunks(res)
      expect(JSON.stringify(cs)).not.toContain("extra_content")
      expect(cs.map((c) => c.delta.tool_calls?.[0] ?? c.finish_reason ?? c.delta)).toEqual([
        { role: "assistant", content: "" },
        { index: 0, id: "call_s1", type: "function", function: { name: "exec", arguments: "" } },
        { index: 0, function: { arguments: '{"command":"ls"}' } },
        { index: 1, id: "call_s2", type: "function", function: { name: "exec", arguments: "" } },
        { index: 1, function: { arguments: "{}" } },
        "tool_calls",
      ])
    })
