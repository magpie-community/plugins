// Round 3 of plugins#3219: antml:parameter namespace support in copiedCall, and a
// trailing cut-short copied hybrid after calls have already been read.
//
// 1) COPIED_INVOKE_END accepts </antml:invoke>, but PARAM_OPEN only matched plain
//    <parameter>, so <antml:parameter name="command">… was dropped and the call
//    came out with arguments={} (a silent loss of the tool's arguments).
//    copiedCall now normalises antml:parameter in the region it hands paramArgs,
//    the way xmlInvoke already does.
// 2) parts() yields tool-call chunks as they are read. A later cut-short hybrid
//    returned an error with no finish_reason after those chunks had gone out.
//    TextTools tracks calls across push() chunks; a trailing copied hybrid cut
//    short then ends the answer as the copied-call rule does, keeping the calls.
//    askTrae only retries before its first event, not after a stream has started.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin, _internal } from "./index.mjs"
import { fakeTrae, signedIn, sse } from "./fake.mjs"
import { v3Parts } from "./agentv3.mjs"

const fn = (name, properties = {}, required = []) => ({ type: "function", function: { name, parameters: { type: "object", properties, required } } })
const TOOLS = [fn("Bash", { command: { type: "string" }, description: { type: "string" } }), fn("Read", { file_path: { type: "string" } })]
const HEAD = '[Assistant called tool Bash">'
const PC = "<" + "/parameter>"
const APC = "<" + "/antml:parameter>"
const IC = "<" + "/invoke>"
const AC = "<" + "/antml:invoke>"
const param = (k, v) => '<parameter name="' + k + '">' + v + PC
const antmlParam = (k, v) => '<antml:parameter name="' + k + '">' + v + APC
const SIZES = [1, 3, 7, 13, 64]

function read(s, size = 0, tools = TOOLS) {
  const t = new _internal.TextTools(tools)
  const out = { text: "", calls: [], error: null }
  const pieces = size ? Array.from({ length: Math.ceil(s.length / size) }, (_, k) => s.slice(k * size, (k + 1) * size)) : [s]
  for (const [k, p] of [...pieces, ""].entries()) {
    const r = t.push(p, k === pieces.length)
    out.text += r.text
    out.calls.push(...r.calls.map((c) => [c.name, JSON.parse(c.arguments)]))
    if (r.error) {
      out.error = r.error
      break
    }
  }
  return out
}

test("antml:parameter in a copied hybrid keeps its command with either invoke close", () => {
  for (const end of [AC, IC])
    for (const size of [0, ...SIZES]) {
      const r = read(HEAD + "\n" + antmlParam("command", "echo hello") + "\n" + end, size)
      expect([end, size, r]).toEqual([end, size, { text: "", calls: [["Bash", { command: "echo hello" }]], error: null }])
    }
})

test("plain parameter with an antml:invoke close keeps its command", () => {
  for (const size of [0, ...SIZES]) {
    const r = read(HEAD + "\n" + param("command", "echo hello") + "\n" + AC, size)
    expect([size, r]).toEqual([size, { text: "", calls: [["Bash", { command: "echo hello" }]], error: null }])
  }
})

test("an unclosed antml:parameter with no invoke close is cut short", () => {
  for (const size of [0, ...SIZES]) {
    const r = read(HEAD + "\n" + '<antml:parameter name="command">echo hello', size)
    expect(r.calls).toEqual([])
    expect(r.error).toContain("cut short")
  }
})

test("an antml:parameter left open but an invoke close present matches xmlInvoke", () => {
  const copied = HEAD + "\n" + '<antml:parameter name="command">echo hello\n' + AC
  const xml = '<antml:invoke name="Bash">\n' + '<antml:parameter name="command">echo hello\n' + AC
  for (const s of [copied, xml])
    for (const size of [0, ...SIZES])
      expect([size, read(s, size)]).toEqual([size, { text: "", calls: [["Bash", { command: "echo hello" }]], error: null }])
})

// Item 2: tool calls read before a trailing cut-short copied hybrid.
// A trailing hybrid with an unclosed plain <parameter> and no invoke close is cut short.
const CUT = HEAD + "\n" + '<parameter name="command">echo cut'
const HYBRID = HEAD + "\n" + param("command", "echo ok") + "\n" + IC
const XML = '<invoke name="Bash"><parameter name="command">echo xml</parameter></invoke>'
const STD = '[Assistant called tool Bash (call_id=call_x) with arguments: {"command":"echo std"}]'
const OWN = '<tool_call>{"name":"Bash","arguments":{"command":"echo own"}}</tool_call>'
const JSONCALL = '{"tool_calls":[{"function":{"name":"Bash","arguments":"{\\"command\\":\\"echo json\\"}"}}]}'
const DSML =
  '<｜DSML｜function_calls>\n' +
  '<｜DSML｜invoke name="Bash">\n' +
  '<｜DSML｜parameter name="command" string="true">echo dsml</｜DSML｜parameter>\n' +
  '</｜DSML｜invoke>\n' +
  '</｜DSML｜function_calls>'
const helpers = { tokensOf: (u) => u, callId: () => "call_new", TextTools: _internal.TextTools }

// v3Parts over a list of output chunks, as parts() sees them
async function viaParts(chunks, tools = TOOLS) {
  const events = (async function* () {
    for (const c of chunks) yield { event: "output", data: { response: c } }
    yield { event: "turn_completion", data: { task_completion: true, finish_reason: "stop" } }
  })()
  const out = { text: "", calls: [], error: null, finish: null, order: [] }
  for await (const p of v3Parts(events, tools, helpers)) {
    if (p.text) out.text += p.text
    if (p.call) {
      out.calls.push([p.call.name, JSON.parse(p.call.arguments)])
      out.order.push("call")
    }
    if (p.error) {
      out.error = p.error
      out.order.push("error")
    }
    if (p.finish) out.finish = p.finish
  }
  return out
}

// Like parts()'s read(): each call goes out as soon as it is read, and an error
// goes out after it — so "call then error" is a real mixed-output stream.
function readOrder(s, size = 0, tools = TOOLS) {
  const t = new _internal.TextTools(tools)
  const events = []
  const pieces = size ? Array.from({ length: Math.ceil(s.length / size) }, (_, k) => s.slice(k * size, (k + 1) * size)) : [s]
  for (const [k, p] of [...pieces, ""].entries()) {
    const r = t.push(p, k === pieces.length)
    events.push(...r.calls.map(() => "call"), ...(r.error ? ["error"] : []))
    if (r.error) break
  }
  return events
}

// A: first output chunk gives a whole call, next gives a cut-short hybrid
test("a call in one output chunk followed by a cut-short hybrid keeps the call, no error", async () => {
  for (const first of [HYBRID, XML, OWN, STD, JSONCALL, DSML])
    for (const size of [0, ...SIZES]) {
      const text = first + "\n" + CUT
      const chunks = size ? Array.from({ length: Math.ceil(text.length / size) }, (_, k) => text.slice(k * size, (k + 1) * size)) : [first, CUT]
      const out = await viaParts(chunks)
      expect(out.order).toEqual(["call"])
      expect(out.error).toBeNull()
      expect(out.calls.length).toBe(1)
      expect(out.finish).toBe("tool_calls")
    }
})

// B: whole call and cut-short hybrid in the same output chunk
test("a whole call and a cut-short hybrid in one output chunk keep the call, no error", async () => {
  for (const first of [HYBRID, XML, OWN, STD, JSONCALL, DSML])
    for (const size of [0, ...SIZES]) {
      const text = first + "\n" + CUT
      const chunks = size ? Array.from({ length: Math.ceil(text.length / size) }, (_, k) => text.slice(k * size, (k + 1) * size)) : [text]
      const out = await viaParts(chunks)
      expect(out.order).toEqual(["call"])
      expect(out.error).toBeNull()
      expect(out.calls.length).toBe(1)
      expect(out.finish).toBe("tool_calls")
    }
})

// C: standard XML call first, cut-short hybrid second
test("a standard XML call followed by a cut-short hybrid keeps the XML call", () => {
  for (const size of [0, ...SIZES]) {
    const r = read(XML + "\n" + CUT, size)
    expect(readOrder(XML + "\n" + CUT, size)).toEqual(["call"])
    expect(r.error).toBeNull()
    expect(r.calls).toEqual([["Bash", { command: "echo xml" }]])
  }
})

// D: standard flatten JSON copiedCall first, cut-short hybrid second
test("a standard flatten JSON copied call followed by a cut-short hybrid keeps the JSON call", () => {
  for (const size of [0, ...SIZES]) {
    const r = read(STD + "\n" + CUT, size)
    expect(readOrder(STD + "\n" + CUT, size)).toEqual(["call"])
    expect(r.error).toBeNull()
    expect(r.calls).toEqual([["Bash", { command: "echo std" }]])
  }
})

// E: no prior call, a cut-short hybrid is still a failure
test("with no prior call, a cut-short hybrid is still CUT_SHORT", () => {
  for (const size of [0, ...SIZES]) {
    const r = read("Working.\n" + CUT, size)
    expect(r.calls).toEqual([])
    expect(r.error).toContain("cut short")
  }
})

// F & G: the plugin's non-stream and SSE paths agree, and neither sends an error
// event after a tool-call chunk.
let f
afterEach(() => f?.close())
async function ask(body, auth = signedIn()) {
  const hooks = await TraeCNAuthPlugin({ client: {} })
  const opts = await hooks.auth.loader(async () => auth)
  return opts.fetch(opts.baseURL + "/chat/completions", { method: "POST", body: JSON.stringify(body) })
}
async function chunks(res) {
  const out = []
  for (const line of (await res.text()).split("\n")) {
    if (!line.startsWith("data: ")) continue
    const d = line.slice(6)
    out.push(d === "[DONE]" ? d : JSON.parse(d))
  }
  return out
}
const callOf = (c) => c.filter((x) => x !== "[DONE]" && x.choices?.length).flatMap((x) => x.choices[0].delta?.tool_calls ?? []).map((t) => [t.function.name, JSON.parse(t.function.arguments)])
const finishOf = (c) => c.filter((x) => x !== "[DONE]" && x.choices?.[0]?.finish_reason).map((x) => x.choices[0].finish_reason)
const body = { model: "glm-5", tools: TOOLS, messages: [{ role: "user", content: "hi" }] }

for (const [label, first, expected] of [
  ["hybrid", HYBRID, { command: "echo ok" }],
  ["xml", XML, { command: "echo xml" }],
  ["standard flatten", STD, { command: "echo std" }],
  ["own tool_call", OWN, { command: "echo own" }],
  ["json tool_calls", JSONCALL, { command: "echo json" }],
  ["dsml", DSML, { command: "echo dsml" }],
]) {
  test(`non-stream and SSE agree on ${label} then a cut-short hybrid, with no error after a call`, async () => {
    const events = [["output", { response: first + "\n" + CUT }], ["done", {}]]
    f = fakeTrae()
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse(events))
    const plain = await (await ask({ ...body, stream: false })).json()
    expect(plain.error).toBeUndefined()
    expect(plain.choices[0].message.tool_calls.map((t) => [t.function.name, JSON.parse(t.function.arguments)])).toEqual([["Bash", expected]])
    expect(plain.choices[0].finish_reason).toBe("tool_calls")

    f.close()
    f = fakeTrae()
    f.route("POST /api/agent/v3/llm_utils_chat", () => sse(events))
    const c = await chunks(await ask({ ...body, stream: true }))
    expect(c.some((x) => x.error)).toBe(false)
    expect(callOf(c)).toEqual([["Bash", expected]])
    expect(finishOf(c)).toEqual(["tool_calls"])
    expect(c.at(-1)).toBe("[DONE]")
  })
}


