// Qoder CN refuses a request whose tool schema holds a $ref it cannot
// resolve: "Execution failed: illegal ref" (plugins#2887). The plugin sent a
// tool's schema as it came, so a schema that pointed at its own definitions
// went out with the pointer, and the vendor's validator answered it. The
// schema's own references are resolved before the request goes out: what a
// pointer names is inlined where the pointer stood, and a pointer that names
// nothing in the schema is left out.
import { afterEach, expect, test } from "bun:test"
import { QoderCNAuthPlugin, _internal } from "./index.mjs"

const { decodeBody } = _internal
const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const frame = (body) => `data: ${JSON.stringify({ headers: {}, body: typeof body === "string" ? body : JSON.stringify(body), statusCodeValue: 200, statusCode: "OK" })}\n\n`
const delta = (d, finish_reason = null) => ({ choices: [{ index: 0, delta: d, finish_reason }], object: "chat.completion.chunk" })

// the plugin's own fetch, with the requests it sent
async function loader(create) {
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    if (u.pathname.endsWith("/model/list")) return Response.json({ chat: [{ key: "dfmodel", display_name: "DeepSeek-Flash", enable: true, max_input_tokens: 1048576 }] })
    if (u.pathname === "/api/v1/jobToken/refresh") return Response.json({ token: "jt", refresh_token: "rt", expires_in: 3_600_000 })
    if (!String(url).includes("agent_chat_generation")) throw new Error("unexpected " + url)
    sent.push(JSON.parse(decodeBody(init.body)))
    return new Response(frame(delta({ content: "ok" }, "stop")) + frame("[DONE]"), { headers: { "Content-Type": "text/event-stream" } })
  }
  const auth = { type: "oauth", access: "jt", refresh: "rt", expires: Date.now() + 3_600_000, uid: "u1", machineId: "m1" }
  const hooks = await create({ client: { auth: { set: async () => {} } } })
  const l = await hooks.auth.loader(async () => auth)
  const ask = (tools) => l.fetch("https://test.invalid/chat/completions", { method: "POST", body: JSON.stringify({ model: "dfmodel", messages: [{ role: "user", content: "hi" }], tools }) })
  return { ask, sent }
}

// the pointers a value holds, wherever they are
const pointersIn = (v, at = "") => {
  if (Array.isArray(v)) return v.flatMap((x, i) => pointersIn(x, `${at}[${i}]`))
  if (!v || typeof v !== "object") return []
  return Object.entries(v).flatMap(([k, x]) => (k === "$ref" ? [`${at}.$ref = ${x}`] : pointersIn(x, `${at}.${k}`)))
}

const item = { type: "object", properties: { name: { type: "string" } }, required: ["name"], description: "An item." }
const plain = { type: "object", properties: { path: { type: "string" } } }
const local = {
  type: "object",
  properties: { item: { $ref: "#/$defs/Item" }, gone: { $ref: "#/$defs/Nope" } },
  $defs: { Item: item },
}
const legacy = {
  type: "object",
  properties: { item: { $ref: "#/definitions/Item" }, part: { $ref: "#/components/schemas/Part" } },
  definitions: { Item: item },
  components: { schemas: { Part: { type: "string", description: "A part." } } },
}
const tool = (name, parameters) => ({ type: "function", function: { name, description: `${name} tool.`, parameters } })

test("a tool's schema reaches Qoder without a pointer the vendor cannot resolve", async () => {
  const { ask, sent } = await loader(QoderCNAuthPlugin)
  await ask([tool("plain", plain), tool("local", local), tool("legacy", legacy)])
  const sent1 = sent[0].tools.map((t) => t.function)
  expect(sent1.map((t) => t.name)).toEqual(["plain", "local", "legacy"])
  // no pointer is left for the vendor to resolve
  expect(pointersIn(sent[0].tools)).toEqual([])
  // the schema that had none goes out as it came
  expect(sent1[0].parameters).toEqual(plain)
  // what a pointer named is inlined where the pointer stood
  expect(sent1[1].parameters.properties.item).toEqual(item)
  expect(sent1[2].parameters.properties.item).toEqual(item)
  expect(sent1[2].parameters.properties.part).toEqual({ type: "string", description: "A part." })
  // a pointer that names nothing in the schema is left out, and the tool
  // stays usable
  expect(sent1[1].parameters.properties.gone).toEqual({})
  expect(sent1[1].parameters.properties.item).toEqual(item)
  expect(sent1[1].parameters.$defs.Item).toEqual(item)
})
