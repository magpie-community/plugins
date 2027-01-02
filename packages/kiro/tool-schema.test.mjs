// Kiro turns down a tool whose input schema doesn't say type "object" at
// its root: {properties: {text: {type: "string"}}, required: ["text"]} is a
// 400 REQUEST_BODY_INVALID from Haiku 5.5, and the same with type "object"
// added a tool call; {} is a 400 too. A tool's input is always an object,
// so the root says so; nothing under it is touched.
import { expect, test, afterAll, afterEach } from "bun:test"
import { KiroAuthPlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
const offline = async () => { throw new Error("no network in tests") }
globalThis.fetch = offline
afterEach(() => (globalThis.fetch = offline))
afterAll(() => (globalThis.fetch = real))

// sent asks through the plugin's fetch with these tools and gives the tool
// specifications Kiro was sent
async function sent(tools) {
  let body
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("generateAssistantResponse")) {
      body = JSON.parse(init.body)
      return new Response(JSON.stringify({ message: "stop here" }), { status: 500 })
    }
    return new Response("{}", { status: 400 }) // GetProfile: a key with no profile
  }
  const hooks = await KiroAuthPlugin({})
  const l = await hooks.auth.loader(async () => ({ type: "api", key: "ksk_test" }))
  await l.fetch("https://kiro.invalid/v1/messages", { method: "POST",
    body: JSON.stringify({ model: "claude-haiku-5.5", messages: [{ role: "user", content: "hi" }], tools }) })
  return body.conversationState.currentMessage.userInputMessage.userInputMessageContext.tools.map((t) => t.toolSpecification.inputSchema.json)
}
const tool = (input_schema) => ({ name: "echo", description: "echo", input_schema })

test("a root with properties and no type is sent as an object, the rest as given", async () => {
  const schema = { properties: { text: { type: "string" } }, required: ["text"] }
  expect(await sent([tool(schema)])).toEqual([{ type: "object", properties: { text: { type: "string" } }, required: ["text"] }])
})

test("the caller's request object isn't changed", () => {
  const req = { model: "auto", messages: [{ role: "user", content: "hi" }],
    tools: [tool({ properties: { text: { type: "string" } } }), tool({ type: ["object", "null"] }), tool({})] }
  const before = structuredClone(req)
  const json = JSON.parse(_internal.buildKiro(req, "auto", "", 0))
  expect(json.conversationState.currentMessage.userInputMessage.userInputMessageContext.tools[0].toolSpecification.inputSchema.json.type).toBe("object")
  expect(req).toEqual(before)
})

test("an empty or missing schema is an object with no properties", async () => {
  expect(await sent([tool({}), { name: "bare", description: "x" }])).toEqual([
    { type: "object", properties: {} }, { type: "object", properties: {} }])
})

test("an object root is sent exactly, its nested unions, refs and keywords kept", async () => {
  const schema = {
    type: "object", additionalProperties: false, $defs: { id: { type: "string" } },
    properties: {
      a: { anyOf: [{ type: "string" }, { type: "null" }] },
      b: { oneOf: [{ $ref: "#/$defs/id" }, { type: "integer" }] },
      c: { properties: { d: { type: "string" } } }, // a nested object without type stays so
      e: { type: "string", nullable: true },
    },
    required: ["a"],
  }
  const before = structuredClone(schema)
  expect(await sent([tool(schema)])).toEqual([before])
})

test("a typeless root union says object beside its branches, which are kept", async () => {
  const schema = { anyOf: [{ properties: { x: { type: "string" } }, required: ["x"] }, { properties: { y: { type: "number" } } }] }
  const [got] = await sent([tool(schema)])
  expect(got.type).toBe("object")
  expect(got.anyOf).toEqual(schema.anyOf)
  expect(schema.type).toBeUndefined()
})

test("a nullable object root is an object; another explicit type is left as the caller said it", async () => {
  expect((await sent([tool({ type: ["object", "null"], properties: { x: { type: "string" } } })]))[0])
    .toEqual({ type: "object", properties: { x: { type: "string" } } })
  expect((await sent([tool({ type: "string" })]))[0]).toEqual({ type: "string" })
})

// yetone/magpie#12220: Qoder CN's send_session_events says maxLength
// 13334357 on an image's base64, and Kiro turned the whole request down.
test("a maxLength over Kiro's limit is sent as the limit, wherever it stands", async () => {
  const data = (maxLength) => ({ type: "string", maxLength })
  const schema = (n) => ({ type: "object", properties: {
    title: data(200), at: data(4194304), image: data(n),
    events: { type: "array", items: { anyOf: [{ type: "object", properties: { data: data(n) } }, { $ref: "#/$defs/e" }] } },
  }, additionalProperties: data(n), $defs: { e: data(n) } })
  expect(await sent([tool(schema(13334357))])).toEqual([schema(4194304)])
})

test("a maxLength that is a parameter's name or a value is left alone", async () => {
  const big = { maxLength: 13334357 }
  const schema = { type: "object", properties: {
    maxLength: { type: "integer", maximum: 13334357 },
    options: { type: "object", default: big, examples: [big], enum: [big], const: big },
  } }
  expect(await sent([tool(schema)])).toEqual([schema])
  const named = (n) => ({ type: "object", properties: { default: { type: "string", maxLength: n } } })
  expect(await sent([tool(named(13334357))])).toEqual([named(4194304)])
})

test("the caller's schema keeps its own maxLength", () => {
  const req = { model: "auto", messages: [{ role: "user", content: "hi" }],
    tools: [tool({ properties: { image: { type: "string", maxLength: 13334357 } } })] }
  const before = structuredClone(req)
  expect(_internal.buildKiro(req, "auto", "", 0)).toContain('"maxLength":4194304')
  expect(req).toEqual(before)
})

// A schema Kiro still turns down ends nobody's group: magpie asks the next
// member when the 400 says it was over the request's shape.
test("only a 400 over a tool's schema says another provider may take the request", async () => {
  const answered = async (status, said) => {
    globalThis.fetch = async (url) => String(url).includes("generateAssistantResponse")
      ? new Response(JSON.stringify(said), { status }) : new Response("{}", { status: 400 })
    const hooks = await KiroAuthPlugin({})
    const l = await hooks.auth.loader(async () => ({ type: "api", key: "ksk_test" }))
    const res = await l.fetch("https://kiro.invalid/v1/messages", { method: "POST",
      body: JSON.stringify({ model: "claude-haiku-5.5", messages: [{ role: "user", content: "hi" }], tools: [tool({ type: "object", properties: {} })] }) })
    return [res.status, res.headers.get("X-Magpie-Shape-Refused"), (await res.json()).error.message]
  }
  const schema = "tool 'send_forward_session_events' parameters: 'maxLength' must not exceed 4194304."
  expect(await answered(400, { message: schema, reason: "TOOL_SCHEMA_INVALID" })).toEqual([400, "1", schema + " (TOOL_SCHEMA_INVALID)"])
  expect(await answered(400, { message: "Improperly formed request.", reason: "REQUEST_BODY_INVALID" })).toEqual([400, null, "Improperly formed request. (REQUEST_BODY_INVALID)"])
  expect((await answered(403, { message: schema, reason: "TOOL_SCHEMA_INVALID" }))[1]).toBeNull()
})
