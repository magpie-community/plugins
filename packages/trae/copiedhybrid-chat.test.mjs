// Plain-chat coverage of plugins#3219: the chain here is
//   Trae SSE (POST /api/agent/v3/llm_utils_chat) -> parts() -> TextTools.push()
//   -> openai() -> Chat Completions (stream or not),
// not agent-v3's v3Parts() on /api/agent/v3/create_agent_task. The agent-v3
// chain was covered in copiedhybrid3.test.mjs; TextTools.hadCall is shared by
// both, so a trailing cut-short copied hybrid must not turn a plain-chat reply
// that already emitted a tool call into a call-plus-error stream.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { TraeCNAuthPlugin } from "./index.mjs"
import { fakeTrae, signedIn, sse } from "./fake.mjs"

const TOOLS = [
  { type: "function", function: { name: "Bash", parameters: { type: "object", properties: { command: { type: "string" }, description: { type: "string" } } } } },
]

const PC = "<" + "/parameter>"
const IC = "<" + "/invoke>"
const HEAD = '[Assistant called tool Bash">'

// the standard hybrid, and the trailing cut-short hybrid
const HYBRID = HEAD + "\n" + '<parameter name="command">echo ok' + PC + "\n" + '<parameter name="description">test' + PC + "\n" + IC
const CUT_HYBRID = HEAD + "\n" + '<parameter name="command">echo cut'

// six prior-call formats, each with its own expected arguments
const DSML =
  '<｜DSML｜function_calls>\n' +
  '<｜DSML｜invoke name="Bash">\n' +
  '<｜DSML｜parameter name="command" string="true">echo dsml</｜DSML｜parameter>\n' +
  '</｜DSML｜invoke>\n' +
  '</｜DSML｜function_calls>'
const VALID = [
  ["hybrid", HYBRID, { command: "echo ok", description: "test" }],
  ["xml", '<invoke name="Bash"><parameter name="command">echo xml</parameter></invoke>', { command: "echo xml" }],
  ["standard flatten copiedCall", '[Assistant called tool Bash (call_id=call_x) with arguments: {"command":"echo std"}]', { command: "echo std" }],
  ["tool_call JSON", '<tool_call>{"name":"Bash","arguments":{"command":"echo own"}}</tool_call>', { command: "echo own" }],
  ["JSON tool_calls", '{"tool_calls":[{"function":{"name":"Bash","arguments":"{\\"command\\":\\"echo json\\"}"}}]}', { command: "echo json" }],
  ["DSML", DSML, { command: "echo dsml" }],
]

let f
afterEach(() => f?.close())

// the real plugin entry, the same ask() shape used by textcall.test.mjs and
// stream.test.mjs: no mock of parts(), no v3Parts()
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

const deltasOf = (c) => c.filter((x) => x !== "[DONE]" && x.choices?.length).map((x) => x.choices[0].delta)
const callsOf = (c) => deltasOf(c).flatMap((d) => d.tool_calls ?? []).map((t) => [t.function.name, JSON.parse(t.function.arguments)])
const finishOf = (c) => c.filter((x) => x !== "[DONE]" && x.choices?.[0]?.finish_reason).map((x) => x.choices[0].finish_reason)
const errorsOf = (c) => c.filter((x) => x !== "[DONE]" && x.error).map((x) => x.error)
const req = (stream) => ({ model: "glm-5", stream, tools: TOOLS, messages: [{ role: "user", content: "hi" }] })

// one fakeTrae route for Trae's chat endpoint, then both answer shapes
function route(events) {
  f?.close()
  f = fakeTrae()
  f.route("POST /api/agent/v3/llm_utils_chat", () => sse(events))
  // prove this fake is only asked llm_utils_chat, never the agent-v3 task path
  return f
}

// assert the same Chat Completions answer in both non-stream and SSE shape
async function expectCall(events, expected) {
  route(events)
  const plainRes = await ask(req(false))
  expect(plainRes.status).toBe(200)
  expect(f.seen.map((r) => r.path)).toEqual(["/api/agent/v3/llm_utils_chat"])
  const plain = await plainRes.json()
  expect(plain.error).toBeUndefined()
  expect(plain.choices[0].message.tool_calls.map((t) => [t.function.name, JSON.parse(t.function.arguments)])).toEqual([["Bash", expected]])
  expect(plain.choices[0].finish_reason).toBe("tool_calls")

  route(events)
  const c = await chunks(await ask(req(true)))
  expect(f.seen.map((r) => r.path)).toEqual(["/api/agent/v3/llm_utils_chat"])
  expect(errorsOf(c)).toEqual([])
  expect(callsOf(c)).toEqual([["Bash", expected]])
  expect(finishOf(c)).toEqual(["tool_calls"])
  expect(c.at(-1)).toBe("[DONE]")
}

// A: valid call in one SSE output event, cut-short hybrid in the next.
for (const [label, valid, expected] of VALID) {
  test(`A: ${label} then a cut-short hybrid in the next output event (stream and not)`, async () => {
    await expectCall([
      ["output", { response: valid }],
      ["output", { response: CUT_HYBRID }],
      ["done", { finish_reason: "stop" }],
    ], expected)
  })
}

// B: valid call and cut-short hybrid in the same SSE output event.
for (const [label, valid, expected] of VALID) {
  test(`B: ${label} and a cut-short hybrid in one output event (stream and not)`, async () => {
    await expectCall([
      ["output", { response: valid + "\n" + CUT_HYBRID }],
      ["done", { finish_reason: "stop" }],
    ], expected)
  })
}

// C: chunk splits across SSE output events and inside one output event.
const SIZES = [1, 3, 7, 13, 64]
const split = (s, size) => Array.from({ length: Math.ceil(s.length / size) }, (_, k) => s.slice(k * size, (k + 1) * size))

test("C: a valid call that ends exactly on a chunk boundary, then a cut-short hybrid", async () => {
  for (const size of SIZES) {
    const events = [...split(HYBRID, size).map((t) => ["output", { response: t }]), ["output", { response: CUT_HYBRID }], ["done", { finish_reason: "stop" }]]
    await expectCall(events, { command: "echo ok", description: "test" })
  }
})

test("C: hybrid head, parameter open tag and content split across chunks (hadCall held across pushes)", async () => {
  // split into three SSE events at the head and at the parameter open tag
  const cut = [HEAD, "\n" + '<parameter name="command">', "echo cut"]
  const events = [
    ["output", { response: HYBRID }],
    ...cut.map((t) => ["output", { response: t }]),
    ["done", { finish_reason: "stop" }],
  ]
  await expectCall(events, { command: "echo ok", description: "test" })
  // and the same whole string split at every size inside one output event
  for (const size of SIZES)
    await expectCall([...split(HYBRID + "\n" + CUT_HYBRID, size).map((t) => ["output", { response: t }]), ["done", { finish_reason: "stop" }]], { command: "echo ok", description: "test" })
})

// D: no prior call, a cut-short hybrid is still a failure in both paths.
test("D: with no prior call, a cut-short hybrid fails in non-stream and SSE", async () => {
  const s = "Working.\n" + CUT_HYBRID
  const events = [["output", { response: s }], ["done", { finish_reason: "stop" }]]

  route(events)
  const plainRes = await ask(req(false))
  const plain = await plainRes.json()
  expect(plainRes.status).toBe(502)
  expect(plain.error?.message).toContain("cut short")
  expect(plain.choices?.[0]?.message?.tool_calls).toBeUndefined()

  route(events)
  const c = await chunks(await ask(req(true)))
  expect(errorsOf(c).length).toBe(1)
  expect(errorsOf(c)[0].message).toContain("cut short")
  expect(callsOf(c)).toEqual([])
  expect(finishOf(c)).toEqual([])
  expect(c.at(-1)).toBe("[DONE]")
})

// Extra checks: failCopied must not swallow other formats' errors, nor duplicate
// calls when several truncated hybrids follow one real call. After a copied
// hybrid (this.copied), #3176's rule drops trailing text; after any other call,
// a truncated plain XML call still surfaces CUT_SHORT.
test("a truncated plain XML call after a non-copied call still reports CUT_SHORT", async () => {
  const own = '<tool_call>{"name":"Bash","arguments":{"command":"echo own"}}</tool_call>'
  const events = [["output", { response: own + "\n" + '<invoke name="Bash"><parameter name="command">echo cut' }], ["done", {}]]
  route(events)
  const plain = await (await ask(req(false))).json()
  expect(plain.error?.message).toContain("cut short")
  expect(plain.choices?.[0]?.message?.tool_calls).toBeUndefined()

  route(events)
  const c = await chunks(await ask(req(true)))
  expect(errorsOf(c).length).toBe(1)
  expect(errorsOf(c)[0].message).toContain("cut short")
  expect(finishOf(c)).toEqual([])
})

test("after a copied hybrid, trailing text is dropped by the existing copied-call rule", async () => {
  await expectCall([
    ["output", { response: HYBRID + "\n" + '<invoke name="Bash"><parameter name="command">echo cut' }],
    ["done", { finish_reason: "stop" }],
  ], { command: "echo ok", description: "test" })
})

test("several cut-short hybrids after one valid call produce one call and no error", async () => {
  const events = [
    ["output", { response: HYBRID }],
    ["output", { response: CUT_HYBRID }],
    ["output", { response: CUT_HYBRID }],
    ["done", { finish_reason: "stop" }],
  ]
  await expectCall(events, { command: "echo ok", description: "test" })
  expect(f.seen.filter((r) => r.path === "/api/agent/v3/create_agent_task").length).toBe(0)
})

test("plain text and a fenced hybrid with no prior call stay text, no error", async () => {
  const s = "说明：\n```\n" + HYBRID + "\n```\n完毕。"
  const events = [["output", { response: s }], ["done", { finish_reason: "stop" }]]
  route(events)
  const plain = await (await ask(req(false))).json()
  expect(plain.error).toBeUndefined()
  expect(plain.choices[0].message.content).toBe(s)
  expect(plain.choices[0].message.tool_calls).toBeUndefined()
  expect(plain.choices[0].finish_reason).toBe("stop")

  route(events)
  const c = await chunks(await ask(req(true)))
  expect(errorsOf(c)).toEqual([])
  expect(callsOf(c)).toEqual([])
  expect(deltasOf(c).map((d) => d.content ?? "").join("")).toBe(s)
  expect(finishOf(c)).toEqual(["stop"])
  expect(c.at(-1)).toBe("[DONE]")
})

// failCopied suppresses every copied-call parse error once a call has been read
// in this round, not only CUT_SHORT: a complete-but-unparseable standard
// flatten copied-call returns UNREADABLE, and in the same push() that error
// would otherwise follow the call chunk with no finish_reason. Both paths must
// agree; with no prior call the same body still fails as UNREADABLE.
const UNREADABLE_COPIED = '[Assistant called tool Bash (call_id=x) with arguments: {"command":}]'
test("UNREADABLE copied-call rule: fails with no prior call, ends the answer after one", async () => {
  const alone = [["output", { response: UNREADABLE_COPIED }], ["done", {}]]
  route(alone)
  const plainAloneRes = await ask(req(false))
  expect(plainAloneRes.status).toBe(502)
  const plainAlone = await plainAloneRes.json()
  expect(plainAlone.error?.message).toContain("can't be read")
  expect(plainAlone.choices?.[0]?.message?.tool_calls).toBeUndefined()
  // a 502 before the first streamed part arrives (first() holds the first event)
  route(alone)
  const sseAlone = await ask(req(true))
  expect(sseAlone.status).toBe(502)
  expect((await sseAlone.json()).error?.message).toContain("can't be read")
  // with leading prose, the stream starts and the error comes as an SSE event
  const withText = [["output", { response: "Working.\n" + UNREADABLE_COPIED }], ["done", {}]]
  route(withText)
  const cAlone = await chunks(await ask(req(true)))
  expect(errorsOf(cAlone).length).toBe(1)
  expect(errorsOf(cAlone)[0].message).toContain("can't be read")
  expect(callsOf(cAlone)).toEqual([])
  expect(finishOf(cAlone)).toEqual([])
})

for (const [label, valid, expected] of VALID) {
  test(`UNREADABLE copied-call after ${label} ends the answer cleanly`, async () => {
    for (const events of [
      [["output", { response: valid }], ["output", { response: UNREADABLE_COPIED }], ["done", { finish_reason: "stop" }]],
      [["output", { response: valid + "\n" + UNREADABLE_COPIED }], ["done", { finish_reason: "stop" }]],
    ]) await expectCall(events, expected)
  })
}
