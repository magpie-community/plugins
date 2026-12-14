// A chat's response_format reaches the model (plugins#1854, Napsta6100k).
// Qoder's request has no field for it: its own CLI asks for a schema with a
// StructuredOutput tool the model is told to call. qoderBody sent messages,
// tools, max_tokens and reasoning only, so a strict json_schema came back
// with an extra "classification" key, or as plain text.
import { afterEach, expect, test } from "bun:test"
import { QoderAuthPlugin, QoderCNAuthPlugin, _internal } from "./index.mjs"

const { qoderBody, formatted, modelInfo, FORMAT_TOOL, decodeBody } = _internal
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const m = modelInfo({ key: "dfmodel", display_name: "DeepSeek-Flash", enable: true, max_input_tokens: 1048576 })
// the issue's own schema
const schema = { type: "object", properties: { topic: { type: "string" } }, required: ["topic"], additionalProperties: false }
const strict = { type: "json_schema", json_schema: { name: "t", strict: true, schema } }
const user = [{ role: "user", content: "Classify: water boils at 100C" }]
const sys = (body) => body.system[0].text
const read = { type: "function", function: { name: "read", description: "read a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }

test("a json_schema of an object, with no tools, is asked as one required StructuredOutput call", () => {
  const body = qoderBody(formatted({ messages: user, response_format: strict }), m)
  expect(body.tools).toEqual([{ type: "function", function: { name: FORMAT_TOOL, description: expect.stringContaining("MUST call this tool exactly once"), parameters: schema } }])
  expect(sys(body)).toContain("You must call an available function in this response.")
  expect(sys(body)).not.toContain("Respond with")
})

test("the format said in words where a tool can't carry it", () => {
  // json_object: any object
  const obj = qoderBody(formatted({ messages: user, response_format: { type: "json_object" } }), m)
  expect(obj.tools).toBeUndefined()
  expect(sys(obj)).toEndWith("Respond with a single JSON object and nothing else.")
  // the caller's own tools stay the only tools, and the schema is said
  const own = qoderBody(formatted({ messages: user, tools: [read], response_format: strict }), m)
  expect(own.tools.map((t) => t.function.name)).toEqual(["read"])
  expect(sys(own)).toEndWith("Respond with a single JSON value and nothing else, matching this JSON schema:\n" + JSON.stringify(schema) + ".")
  // a schema that isn't an object's can't be a function's parameters
  const list = { type: "json_schema", json_schema: { name: "l", schema: { type: "array", items: { type: "string" } } } }
  const arr = qoderBody(formatted({ messages: user, response_format: list }), m)
  expect(arr.tools).toBeUndefined()
  expect(sys(arr)).toContain('matching this JSON schema:\n{"type":"array"')
  // text, or none, adds nothing
  for (const response_format of [undefined, { type: "text" }]) {
    const plain = qoderBody(formatted({ messages: user, response_format }), m)
    expect(plain.tools).toBeUndefined()
    expect(sys(plain)).not.toContain("Respond with")
  }
})

// a loader whose Qoder answers with the given chat chunks, as SSE
const frame = (body) => `data: ${JSON.stringify({ headers: {}, body: typeof body === "string" ? body : JSON.stringify(body), statusCodeValue: 200, statusCode: "OK" })}\n\n`
const delta = (d, finish_reason = null) => ({ choices: [{ index: 0, delta: d, finish_reason }], object: "chat.completion.chunk" })
async function loader(create, chunks) {
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    if (u.pathname.endsWith("/model/list")) return Response.json({ chat: [{ key: "dfmodel", display_name: "DeepSeek-Flash", enable: true, max_input_tokens: 1048576 }] })
    if (u.pathname === "/api/v1/jobToken/refresh") return Response.json({ token: "jt", refresh_token: "rt", expires_in: 3_600_000 })
    if (!String(url).includes("agent_chat_generation")) throw new Error("unexpected " + url)
    sent.push(JSON.parse(decodeBody(init.body)))
    const sse = chunks.map(frame).join("") + frame({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 5 } }) + frame("[DONE]")
    return new Response(sse, { headers: { "Content-Type": "text/event-stream" } })
  }
  const auth = { type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000, uid: "u1", machineId: "m1" }
  const hooks = await create({ client: { auth: { set: async () => {} } } })
  const l = await hooks.auth.loader(async () => auth)
  const ask = (extra) => l.fetch("https://test.invalid/chat/completions", { method: "POST", body: JSON.stringify({ model: "dfmodel", messages: user, ...extra }) })
  return { ask, sent }
}

// what a client reads of a streamed reply: the text, the calls and the finish
async function streamed(res) {
  let text = ""
  const calls = []
  let finish = null
  for (const line of (await res.text()).split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue
    const c = JSON.parse(line.slice(6)).choices?.[0]
    if (c?.delta?.content) text += c.delta.content
    if (c?.delta?.tool_calls) calls.push(...c.delta.tool_calls)
    if (c?.finish_reason) finish = c.finish_reason
  }
  return { text, calls, finish }
}

// Qoder calling the tool natively, its arguments in two pieces, after a
// line of text the answer can't hold
const called = [
  delta({ content: "Here is the JSON:" }),
  delta({ tool_calls: [{ index: 0, id: "call_q1", type: "function", function: { name: FORMAT_TOOL, arguments: '{"topic":' } }] }),
  delta({ tool_calls: [{ index: 0, function: { arguments: '"science"}' } }] }),
  delta({}, "tool_calls"),
]

for (const [site, create] of [["qoder", QoderAuthPlugin], ["qoder-cn", QoderCNAuthPlugin]]) {
  test(`${site}: the StructuredOutput call is the answer's content, finished stop`, async () => {
    const { ask, sent } = await loader(create, called)
    const res = await ask({ response_format: strict })
    expect(res.status).toBe(200)
    const j = await res.json()
    expect(j.choices[0].message.content).toBe('{"topic":"science"}')
    expect(j.choices[0].message.tool_calls).toBeUndefined()
    expect(j.choices[0].finish_reason).toBe("stop")
    expect(j.usage.prompt_tokens).toBe(9)
    expect(sent[0].tools.map((t) => t.function.name)).toEqual([FORMAT_TOOL])
    expect(sent[0].tools[0].function.parameters).toEqual(schema)
  })

  test(`${site}: streamed, the call's arguments come as content deltas`, async () => {
    const { ask } = await loader(create, called)
    const res = await ask({ response_format: strict, stream: true })
    expect(res.status).toBe(200)
    expect(await streamed(res)).toEqual({ text: '{"topic":"science"}', calls: [], finish: "stop" })
  })
}

test("a model that answers in text with no call still gives its text", async () => {
  const { ask } = await loader(QoderAuthPlugin, [delta({ content: '{"topic":' }), delta({ content: '"science"}' }), delta({}, "stop")])
  const j = await (await ask({ response_format: strict })).json()
  expect([j.choices[0].message.content, j.choices[0].finish_reason]).toEqual(['{"topic":"science"}', "stop"])
  expect(await streamed(await ask({ response_format: strict, stream: true }))).toEqual({ text: '{"topic":"science"}', calls: [], finish: "stop" })
})

test("with the caller's own tools, a call stays a call", async () => {
  const chunks = [delta({ tool_calls: [{ index: 0, id: "call_r", type: "function", function: { name: "read", arguments: '{"path":"a"}' } }] }), delta({}, "tool_calls")]
  const { ask, sent } = await loader(QoderAuthPlugin, chunks)
  const j = await (await ask({ tools: [read], response_format: strict })).json()
  expect(j.choices[0].finish_reason).toBe("tool_calls")
  expect(j.choices[0].message.tool_calls[0].function).toEqual({ name: "read", arguments: '{"path":"a"}' })
  expect(sent[0].tools.map((t) => t.function.name)).toEqual(["read"])
  expect(sent[0].system[0].text).toContain("matching this JSON schema")
})
