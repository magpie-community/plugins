// Qoder CN's oa_qwen-plus-main refuses a request whose tools' schemas hold
// a $ref: a 400 "Execution failed: illegal ref, {" (plugins#2887). It is
// asked again once with each pointer resolved, and sent later requests that
// way from the start. Every other model gets the schema as the client wrote
// it. What that model really refuses is a property named $ref: a pointer
// alone it takes (the reporter's table), so the name goes first.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { QoderAuthPlugin, QoderCNAuthPlugin, _internal } from "./index.mjs"

const { decodeBody, resolvedRefs, saidRefNames, REFLESS, REFNAMES } = _internal
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))
beforeEach(() => (REFLESS.clear(), REFNAMES.clear()))

// the issue's own words
const SAID = "[FAIL]node:oa_qwen-plus-main msg:Execution failed: illegal ref, {"
const OK = `data: ${JSON.stringify({ body: JSON.stringify({ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] }) })}\n\ndata: ${JSON.stringify({ body: "[DONE]" })}\n\n`
const pointers = (tools) => (JSON.stringify(tools).match(/"\$ref":"[^"]*"/g) ?? []).map((s) => s.slice(8, -1))

// a loader whose oa_qwen-plus-main refuses a $ref, in the HTTP reply or in
// the stream's envelope; stubborn refuses it with none left too, and
// refuses says which tools it won't take when that isn't a pointer
const named = (tools) => /"\$ref":[^"]/.test(JSON.stringify(tools))
async function loader(create, { inStream = false, stubborn = false, refuses = (tools) => pointers(tools).length } = {}) {
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    if (u.pathname.endsWith("/model/list")) return Response.json({ chat: ["oa_qwen-plus-main", "dfmodel"].map((key) => ({ key, display_name: key, enable: true, max_input_tokens: 1048576 })) })
    if (u.pathname === "/api/v1/jobToken/refresh") return Response.json({ token: "jt", refresh_token: "rt", expires_in: 3_600_000 })
    if (!String(url).includes("agent_chat_generation")) throw new Error("unexpected " + url)
    const body = JSON.parse(decodeBody(init.body))
    sent.push({ model: body.model_config.key, tools: body.tools, id: body.request_id })
    if (body.model_config.key === "oa_qwen-plus-main" && (stubborn || refuses(body.tools))) {
      const text = JSON.stringify({ message: SAID })
      if (inStream) return new Response(`data: ${JSON.stringify({ headers: {}, body: text, statusCodeValue: 400, statusCode: "BAD_REQUEST" })}\n\n`, { headers: { "Content-Type": "text/event-stream" } })
      return new Response(text, { status: 400 })
    }
    return new Response(OK, { headers: { "Content-Type": "text/event-stream" } })
  }
  const auth = { type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000, uid: "u1", machineId: "m1" }
  const hooks = await create({ client: { auth: { set: async () => {} } } })
  const l = await hooks.auth.loader(async () => auth)
  const ask = (model, parameters) =>
    l.fetch("https://test.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], tools: [{ type: "function", function: { name: "t", description: "T.", parameters } }] }),
    })
  return { ask, sent }
}

const item = { type: "object", properties: { name: { type: "string" } }, required: ["name"] }
const schema = { type: "object", properties: { item: { $ref: "#/$defs/Item" } }, $defs: { Item: item } }

for (const [site, create] of [["qoder-cn", QoderCNAuthPlugin], ["qoder", QoderAuthPlugin]])
  for (const inStream of [false, true])
    test(`${site}: a model that refuses a $ref ${inStream ? "in the stream" : "with a 400"} is asked again with it resolved, and later ones from the start`, async () => {
      const { ask, sent } = await loader(create, { inStream })
      const res = await ask("oa_qwen-plus-main", schema)
      expect(res.status).toBe(200)
      expect((await res.json()).choices[0].message.content).toBe("OK")
      expect(sent.map((s) => pointers(s.tools))).toEqual([["#/$defs/Item"], []])
      expect(sent[1].tools[0].function.parameters).toEqual({ type: "object", properties: { item } })
      expect(sent[1].id).not.toBe(sent[0].id)
      expect((await ask("oa_qwen-plus-main", schema)).status).toBe(200)
      expect(sent.length).toBe(3)
      expect(pointers(sent[2].tools)).toEqual([])
    })

test("every other model gets the schema as the client wrote it, before and after one refused", async () => {
  const { ask, sent } = await loader(QoderCNAuthPlugin)
  await ask("dfmodel", schema)
  await ask("oa_qwen-plus-main", schema)
  await ask("dfmodel", schema)
  expect(sent.filter((s) => s.model === "dfmodel").map((s) => s.tools[0].function.parameters)).toEqual([schema, schema])
})

test("a refusal with no pointer to resolve, or after they are, is said once", async () => {
  const { ask, sent } = await loader(QoderCNAuthPlugin, { stubborn: true })
  const res = await ask("oa_qwen-plus-main", { type: "object", properties: { a: { type: "string" } } })
  expect(res.status).toBeGreaterThanOrEqual(400)
  expect((await res.json()).error.message).toContain("illegal ref")
  expect(sent.length).toBe(1)
  expect(REFLESS.size).toBe(0)
  expect((await ask("oa_qwen-plus-main", schema)).status).toBeGreaterThanOrEqual(400)
  expect(sent.length).toBe(3)
})

test("resolvedRefs puts what a pointer names in its place", () => {
  const s = {
    type: "object",
    properties: {
      list: { type: "array", items: { $ref: "#/definitions/Item" } },
      either: { anyOf: [{ $ref: "#/$defs/a~1b" }, { type: "null" }] },
      worded: { $ref: "#/$defs/Item", description: "This one." },
      chained: { $ref: "#/$defs/Chain" },
      gone: { $ref: "#/$defs/Nope" },
      outside: { $ref: "https://example.com/s.json" },
      $ref: { type: "string", description: "a parameter named $ref" },
    },
    $defs: { Item: { ...item, description: "An item." }, "a/b": { type: "number" }, Chain: { $ref: "#/$defs/Item" } },
    definitions: { Item: item },
  }
  const before = structuredClone(s)
  expect(resolvedRefs(s)).toEqual({
    type: "object",
    properties: {
      list: { type: "array", items: item },
      either: { anyOf: [{ type: "number" }, { type: "null" }] },
      worded: { ...item, description: "This one." },
      chained: { ...item, description: "An item." },
      gone: {},
      outside: {},
      $ref: { type: "string", description: "a parameter named $ref" },
    },
  })
  expect(s).toEqual(before)
})

test("resolvedRefs ends on definitions that name themselves, and on ones that multiply", () => {
  const tree = { type: "object", properties: { root: { $ref: "#/$defs/Node" } }, $defs: { Node: { type: "object", properties: { v: { type: "string" }, kids: { type: "array", items: { $ref: "#/$defs/Node" } } } } } }
  expect(resolvedRefs(tree)).toEqual({ type: "object", properties: { root: { type: "object", properties: { v: { type: "string" }, kids: { type: "array", items: {} } } } } })
  expect(resolvedRefs({ type: "object", properties: { self: { $ref: "#" } }, $defs: { Item: item } })).toEqual({ type: "object", properties: { self: { type: "object", properties: { self: {} } } } })
  // each names the next ten times: 10^12 with no end to it
  const $defs = { d12: { type: "string" } }
  for (let i = 0; i < 12; i++) $defs[`d${i}`] = { type: "object", properties: Object.fromEntries(Array.from({ length: 10 }, (_, j) => [`p${j}`, { $ref: `#/$defs/d${i + 1}` }])) }
  const out = JSON.stringify(resolvedRefs({ type: "object", properties: { a: { $ref: "#/$defs/d0" } }, $defs }))
  expect(out).not.toContain('"$ref":')
  expect(out.length).toBeLessThan(2_000_000)
})

// the reporter's smallest request, and SigNoz's CommonJSONRef under $defs
const bare = { type: "object", properties: { $ref: { type: "string" } }, required: ["$ref"] }
const signoz = {
  type: "object",
  properties: { panels: { type: "array", items: { type: "object", properties: { content: { $ref: "#/$defs/CommonJSONRef" } } } } },
  $defs: { CommonJSONRef: { type: "object", description: "A reference.", properties: { $ref: { type: "string" } }, additionalProperties: false } },
}

for (const [site, create] of [["qoder-cn", QoderCNAuthPlugin], ["qoder", QoderAuthPlugin]])
  for (const inStream of [false, true])
    test(`${site}: a property named $ref refused ${inStream ? "in the stream" : "with a 400"} is said in words, its pointers left as they are`, async () => {
      const { ask, sent } = await loader(create, { inStream, refuses: named })
      expect((await ask("oa_qwen-plus-main", bare)).status).toBe(200)
      expect(sent.length).toBe(2)
      expect(sent[1].tools[0].function.parameters).toEqual({ type: "object", properties: {}, description: 'Must have the key "$ref": {"type":"string"}' })
      expect((await ask("oa_qwen-plus-main", signoz)).status).toBe(200)
      expect(sent.length).toBe(3)
      expect(sent[2].tools[0].function.parameters).toEqual({ ...signoz, $defs: { CommonJSONRef: { type: "object", description: 'A reference. May have the key "$ref": {"type":"string"}', properties: {} } } })
      expect((await ask("dfmodel", signoz)).status).toBe(200)
      expect(sent[3].tools[0].function.parameters).toEqual(signoz)
      expect([REFNAMES.size, REFLESS.size]).toEqual([1, 0])
    })

test("a model that refuses the name and then the pointers is asked once for each", async () => {
  const { ask, sent } = await loader(QoderCNAuthPlugin, { refuses: (tools) => named(tools) || pointers(tools).length })
  expect((await ask("oa_qwen-plus-main", signoz)).status).toBe(200)
  expect(sent.length).toBe(3)
  expect([named(sent[2].tools), pointers(sent[2].tools)]).toEqual([false, []])
  expect((await ask("oa_qwen-plus-main", signoz)).status).toBe(200)
  expect(sent.length).toBe(4)
  const stubborn = await loader(QoderCNAuthPlugin, { stubborn: true })
  expect((await stubborn.ask("oa_qwen-plus-main", bare)).status).toBeGreaterThanOrEqual(400)
  REFNAMES.clear(), REFLESS.clear()
  expect((await stubborn.ask("oa_qwen-plus-main", signoz)).status).toBeGreaterThanOrEqual(400)
  expect(stubborn.sent.length).toBe(1 + 3)
})

test("the arguments of a call that writes the key come back as the model wrote them", async () => {
  const args = '{"$ref":"#/spec/panels/a"}'
  const { ask } = await loader(QoderCNAuthPlugin, { refuses: named })
  const fake = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await fake(url, init)
    if (res.status !== 200 || !String(url).includes("agent_chat_generation")) return res
    const call = { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "t", arguments: args } }] }, finish_reason: "tool_calls" }] }
    return new Response(`data: ${JSON.stringify({ body: JSON.stringify(call) })}\n\ndata: ${JSON.stringify({ body: "[DONE]" })}\n\n`, { headers: { "Content-Type": "text/event-stream" } })
  }
  const res = await ask("oa_qwen-plus-main", bare)
  expect((await res.json()).choices[0].message.tool_calls[0].function).toEqual({ name: "t", arguments: args })
})

test("saidRefNames finds the name wherever a schema is, and only there", () => {
  const one = { type: "object", properties: { $ref: { type: "string" }, a: { type: "number" } }, required: ["$ref", "a"] }
  const said = { type: "object", properties: { a: { type: "number" } }, required: ["a"], description: 'Must have the key "$ref": {"type":"string"}' }
  const s = {
    type: "object",
    properties: { properties: one, list: { type: "array", items: { anyOf: [one, { type: "null" }] } }, any: { type: "object", additionalProperties: one, default: { properties: { $ref: { type: "string" } } } } },
  }
  const before = structuredClone(s)
  expect(saidRefNames(s)).toEqual({
    type: "object",
    properties: { properties: said, list: { type: "array", items: { anyOf: [said, { type: "null" }] } }, any: { type: "object", additionalProperties: said, default: { properties: { $ref: { type: "string" } } } } },
  })
  expect(s).toEqual(before)
  expect(saidRefNames(schema)).toEqual(schema)
  expect(saidRefNames(undefined)).toBe(undefined)
})
