// amr-link's chat completions turn away ordinary shapes with a 400 that
// names no field (plugins#2330, pcc-258's measurements against amr-link with
// a Design Plan Plus account on deepseek-v4.1-flash-eco). Each case below is
// a shape from that report, sent through the plugin's fetch to a stand-in
// for amr-link that refuses exactly what the report found refused: what
// reaches it must be answered, and still mean what the caller asked.
import { afterEach, expect, test } from "bun:test"
import { _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})

// the report's error bodies, as amr-link sent them
const UPSTREAM_FAILED = { error: { message: "[code=upstream_error] The request could not be completed.", type: "upstream_error" } }
const EMPTY_CONTENT = { error: { message: "empty_message_content", type: "invalid_request_error", code: "empty_message_content" } }

const upper = (s) => JSON.stringify(s ?? null).match(/"type":"[^"]*[A-Z][^"]*"/)
// refused is what the report found amr-link refusing, or undefined for a
// body it answers
function refused(body) {
  const names = new Set()
  for (const t of body.tools ?? []) {
    const p = t.function?.parameters
    if (names.has(t.function?.name)) return UPSTREAM_FAILED
    names.add(t.function?.name)
    if (!p || typeof p !== "object" || !Object.keys(p).length) return UPSTREAM_FAILED
    if (p.type !== "object") return UPSTREAM_FAILED
    if (upper(p)) return UPSTREAM_FAILED
  }
  if (body.response_format?.type === "json_object") return UPSTREAM_FAILED
  for (const m of body.messages ?? []) {
    if (Array.isArray(m.content) && (!m.content.length || m.content.every((p) => p.type === "text" && p.text === ""))) return UPSTREAM_FAILED
    if (m.role === "user" && m.content === "") return EMPTY_CONTENT
  }
  return undefined
}

// send asks the plugin's fetch for body on chat completions, and gives back
// the answer and the body that reached amr-link
async function send(body, path = "/v1/chat/completions") {
  const sent = []
  globalThis.fetch = async (input, init = {}) => {
    const text = init.body ?? (input instanceof Request ? await input.text() : undefined)
    sent.push(JSON.parse(text))
    const no = refused(JSON.parse(text))
    return no ? Response.json(no, { status: 400 }) : Response.json({ id: "chatcmpl-1", choices: [] })
  }
  const res = await _internal.signFor("sk-amr-b")("https://amr-link.open-design.ai" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  expect(sent.length).toBe(1)
  return { res, sent: sent[0] }
}

const chat = (extra) => ({ model: "deepseek-v4.1-flash-eco", messages: [{ role: "user", content: "hi" }], ...extra })
const tool = (fn) => ({ type: "function", function: { name: "t", description: "d", ...fn } })
const NO_ARGS = { type: "object", properties: {} }

test("the report's reproducer, a tool with no parameters, is answered as a tool that takes none", async () => {
  // the reproducer's body, byte for byte
  const { res, sent } = await send('{"model":"deepseek-v4.1-flash-eco",\n       "messages":[{"role":"user","content":"hi"}],\n       "tools":[{"type":"function","function":{"name":"t","description":"d"}}]}')
  expect(res.status).toBe(200)
  expect(sent.tools).toEqual([{ type: "function", function: { name: "t", description: "d", parameters: NO_ARGS } }])
})

for (const [shape, parameters] of [
  ["null", null],
  ["{}", {}],
]) {
  test(`parameters: ${shape} takes no arguments`, async () => {
    const { res, sent } = await send(chat({ tools: [tool({ parameters })] }))
    expect(res.status).toBe(200)
    expect(sent.tools[0].function.parameters).toEqual(NO_ARGS)
  })
}

test("a root with properties and no type is an object's", async () => {
  const parameters = { properties: { path: { type: "string" } }, required: ["path"] }
  const { res, sent } = await send(chat({ tools: [tool({ parameters })] }))
  expect(res.status).toBe(200)
  expect(sent.tools[0].function.parameters).toEqual({ type: "object", properties: { path: { type: "string" } }, required: ["path"] })
})

test("type words in upper case go in lower case at every depth; data stays as written", async () => {
  const parameters = {
    type: "OBJECT",
    properties: {
      mode: { type: "STRING", enum: ["FAST", "SLOW"], default: "FAST" },
      // a property named "type" is a schema, not a type word
      type: { type: "STRING" },
      tags: { type: "ARRAY", items: { type: "STRING" } },
      when: { anyOf: [{ type: "NUMBER" }, { type: ["STRING", "NULL"] }] },
    },
  }
  const { res, sent } = await send(chat({ tools: [tool({ parameters })] }))
  expect(res.status).toBe(200)
  expect(sent.tools[0].function.parameters).toEqual({
    type: "object",
    properties: {
      mode: { type: "string", enum: ["FAST", "SLOW"], default: "FAST" },
      type: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
      when: { anyOf: [{ type: "number" }, { type: ["string", "null"] }] },
    },
  })
})

for (const key of ["oneOf", "anyOf"]) {
  test(`a root ${key} of objects is one object with every branch's properties`, async () => {
    const parameters = {
      description: "move or copy",
      [key]: [
        { type: "object", properties: { op: { const: "move" }, from: { type: "string" }, to: { type: "string" } }, required: ["op", "from", "to"] },
        { type: "object", properties: { op: { const: "copy" }, from: { type: "string" } }, required: ["op", "from"] },
      ],
    }
    const { res, sent } = await send(chat({ tools: [tool({ parameters })] }))
    expect(res.status).toBe(200)
    expect(sent.tools[0].function.parameters).toEqual({
      description: "move or copy",
      type: "object",
      properties: { op: { anyOf: [{ const: "move" }, { const: "copy" }] }, from: { type: "string" }, to: { type: "string" } },
      required: ["op", "from"],
    })
  })
}

test("of two tools of one name the first is sent", async () => {
  const a = { type: "function", function: { name: "search", description: "server a", parameters: { type: "object", properties: { q: { type: "string" } } } } }
  const b = { type: "function", function: { name: "search", description: "server b", parameters: { type: "object", properties: { query: { type: "string" } } } } }
  const { res, sent } = await send(chat({ tools: [a, b, tool({ name: "other", parameters: NO_ARGS })] }))
  expect(res.status).toBe(200)
  expect(sent.tools.map((t) => t.function.description)).toEqual(["server a", "d"])
})

for (const stream of [true, false]) {
  test(`response_format json_object (${stream ? "streamed" : "not streamed"}) is asked as json_schema of any object`, async () => {
    const { res, sent } = await send(chat({ stream, response_format: { type: "json_object" } }))
    expect(res.status).toBe(200)
    expect(sent.response_format).toEqual({ type: "json_schema", json_schema: { name: "response", schema: { type: "object" } } })
    expect(sent.stream).toBe(stream)
  })
}

test("a json_schema format goes as given", async () => {
  const response_format = { type: "json_schema", json_schema: { name: "r", schema: { type: "object", properties: { a: { type: "string" } } }, strict: true } }
  const { res, sent } = await send(chat({ response_format }))
  expect(res.status).toBe(200)
  expect(sent.response_format).toEqual(response_format)
})

test("empty content: empty text parts and empty user turns are left out, a tool's and an assistant's say \"\"", async () => {
  const messages = [
    { role: "user", content: [] },
    { role: "user", content: [{ type: "text", text: "" }] },
    { role: "user", content: "" },
    { role: "user", content: [{ type: "text", text: "" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }, { type: "text", text: "what is this?" }] },
    { role: "assistant", content: [], tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: [{ type: "text", text: "" }] },
    { role: "tool", tool_call_id: "c1", content: "" },
    { role: "user", content: "go on" },
  ]
  const { res, sent } = await send({ model: "deepseek-v4.1-flash-eco", messages })
  expect(res.status).toBe(200)
  expect(sent.messages).toEqual([
    { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }, { type: "text", text: "what is this?" }] },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "t", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: "" },
    { role: "tool", tool_call_id: "c1", content: "" },
    { role: "user", content: "go on" },
  ])
})

test("a request with nothing to repair goes as it came, byte for byte", async () => {
  const body = JSON.stringify(chat({ stream: true, tools: [tool({ parameters: { type: "object", properties: { when: { anyOf: [{ type: "string" }, { type: "null" }] } } } })] }))
  const sent = []
  globalThis.fetch = async (input, init = {}) => {
    sent.push(init.body)
    return Response.json({})
  }
  await _internal.signFor("sk-amr-b")("https://amr-link.open-design.ai/v1/chat/completions", { method: "POST", body })
  expect(sent).toEqual([body])
})

test("a root of another type goes as given, and its 400 fails over", async () => {
  for (const parameters of [{ type: "string" }, { type: "array", items: { type: "string" } }, { type: ["string", "null"] }]) {
    const { res, sent } = await send(chat({ tools: [tool({ parameters })] }))
    expect(sent.tools[0].function.parameters).toEqual(parameters)
    expect(res.status).toBe(400)
    expect(res.headers.get("x-magpie-shape-refused")).toBe("1")
  }
})

test("Responses and Anthropic's messages go as they came", async () => {
  for (const [path, body] of [
    ["/v1/responses", { model: "deepseek-v4-pro", input: "hi", tools: [{ type: "function", name: "t", description: "d" }], text: { format: { type: "json_object" } } }],
    ["/v1/messages", { model: "glm-5.3-flash", max_tokens: 10, messages: [{ role: "user", content: "hi" }], tools: [{ name: "t", input_schema: { type: "OBJECT" } }] }],
  ]) {
    const sent = []
    globalThis.fetch = async (input, init = {}) => {
      sent.push(init.body)
      return Response.json({})
    }
    await _internal.signFor("sk-amr-b")("https://amr-link.open-design.ai" + path, { method: "POST", body: JSON.stringify(body) })
    expect(sent).toEqual([JSON.stringify(body)])
  }
})

test("the caller's body is never changed in place", () => {
  const body = chat({ tools: [tool({ parameters: { type: "OBJECT" } }), tool({})], response_format: { type: "json_object" }, messages: [{ role: "user", content: "" }, { role: "user", content: "hi" }] })
  const before = JSON.stringify(body)
  const out = _internal.chatShaped(body)
  expect(JSON.stringify(body)).toBe(before)
  expect(out).not.toBe(body)
  expect(out.tools).toEqual([tool({ parameters: NO_ARGS })])
})
