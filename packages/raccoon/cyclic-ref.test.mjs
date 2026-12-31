import { afterEach, beforeEach, expect, test } from "bun:test"
import { RaccoonAuthPlugin, _internal } from "./index.mjs"

// plugins#3066: a tool whose parameters recurse through $refs (a Gmail draft's
// MIME parts) is refused before generation, 400 "tools[60].***.parameters
// contains cyclic $ref", and one such tool failed the whole turn. The refused
// request is asked once more with the recursion cut.
const { CYCLELESS, cyclicRefs, uncycled } = _internal
const refsCycle = (schema) => cyclicRefs(schema).size > 0

const THINKING = {
  supported: true,
  can_disable: true,
  default_level: "level_3",
  display_levels: [
    { value: "level_1", label: "Low" },
    { value: "level_3", label: "Medium" },
    { value: "level_5", label: "High" },
  ],
}
const part = "#/$defs/GmailMessagePartRequest"
const draft = () => ({
  type: "object",
  required: ["draft_id"],
  properties: {
    draft_id: { type: "string" },
    payload: { anyOf: [{ $ref: part }, { type: "null" }] },
  },
  $defs: {
    GmailMessagePartRequest: {
      type: "object",
      required: ["mime_type"],
      properties: {
        mime_type: { type: "string" },
        parts: { anyOf: [{ type: "array", items: { $ref: part } }, { type: "null" }] },
      },
    },
  },
})
const tool = (name, parameters) => ({ type: "function", function: { name, parameters } })
const plain = tool("read_file", { type: "object", properties: { path: { $ref: "#/$defs/Path" } }, $defs: { Path: { type: "string" } } })

let server
let chats
let refreshed
let answer // the vendor's answer to a chat other than the refusal, null for its own

// forget drops what the plugin keeps between requests. The renewals are kept by
// refresh token, and other files of this package sign in with "r1" too: left
// behind, they were sent this file's "renewed" when it ran first (CI runs the
// files in no set order).
const forget = () => {
  const { catalogs, catalogPending, catalogWarm, kinds, renewed, renewing, unsaved } = _internal
  for (const m of [catalogs, catalogPending, catalogWarm, kinds, renewed, renewing, unsaved]) m.clear()
}

// The fake vendor refuses a body with a tool whose pointers lead back, as
// SenseTime does, and takes every other.
beforeEach(() => {
  chats = []
  refreshed = 0
  answer = () => null
  CYCLELESS.clear()
  forget()
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path.endsWith("/model_catalog")) {
        const models = [{ name: "sn-qwen4-max-p", params: { max_tokens: 1000, raccoon_thinking: THINKING } }]
        return Response.json({ code: 0, data: { categories: [{ type: "chat", models }] } })
      }
      if (path.endsWith("/auth/v1/refresh")) {
        refreshed++
        return Response.json({ data: { access_token: "renewed", refresh_token: "r2", expires_in: 3600 } })
      }
      if (path.endsWith("/chat/completions")) {
        const body = await req.json()
        chats.push(body)
        const own = answer(body, req)
        if (own) return own
        const i = (body.tools ?? []).findIndex((t) => refsCycle(t.function.parameters))
        if (i >= 0) return Response.json({ error: { message: `tools[${i}].***.parameters contains cyclic $ref` } }, { status: 400 })
        return Response.json({ choices: [{ message: { content: "ok" } }] })
      }
      return new Response("{}", { status: 404 })
    },
  })
  process.env.RACCOON_MAIN_SITE_URL = `http://127.0.0.1:${server.port}`
})
afterEach(() => {
  server.stop(true)
  delete process.env.RACCOON_MAIN_SITE_URL
  forget()
})

async function chat(body) {
  const auth = { type: "oauth", access: "tok", accountId: "Raccoon-pu-1", refresh: "r1", expires: Date.now() + 3_600_000 }
  const hooks = await RaccoonAuthPlugin({ client: { auth: { set: async () => {} } } })
  const loaded = await hooks.auth.loader(async () => auth)
  return loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "sn-qwen4-max", messages: [{ role: "user", content: "Reply OK." }], ...body }),
  })
}

test("a tool schema that recurses is cut and the request asked once more", async () => {
  const res = await chat({ tools: [plain, tool("update_draft", draft())] })
  expect(res.status).toBe(200)
  expect(chats).toHaveLength(2)
  expect(chats[0].tools[1].function.parameters).toEqual(draft())
  const cut = chats[1].tools[1].function.parameters
  expect(JSON.stringify(cut)).not.toContain("$ref")
  expect(cut.required).toEqual(["draft_id"])
  expect(cut.properties.draft_id).toEqual({ type: "string" })
  // four levels of parts, then an object of no said shape
  let at = cut.properties.payload.anyOf[0]
  for (let i = 0; i < 4; i++) {
    expect(at.properties.mime_type).toEqual({ type: "string" })
    at = at.properties.parts.anyOf[0].items
  }
  expect(at).toEqual({ type: "object" })
  // the tool that doesn't recurse goes as the host sent it, its pointer too
  expect(chats[1].tools[0]).toEqual(plain)
})

test("the second ask keeps the model, level and output limit the first was given", async () => {
  const res = await chat({ tools: [tool("update_draft", draft())], reasoning_effort: "high", max_tokens: 5000 })
  expect(res.status).toBe(200)
  const [first, second] = chats.map(({ tools, ...rest }) => rest)
  expect(first.model).toBe("sn-qwen4-max-p")
  expect(first.max_tokens).toBe(1000)
  expect(first.raccoon_thinking_level).toBe("level_5")
  expect(second).toEqual(first)
})

test("a model that refused one is sent the cut schema from the start", async () => {
  await chat({ tools: [tool("update_draft", draft())] })
  await chat({ tools: [plain, tool("update_draft", draft())] })
  expect(chats).toHaveLength(3)
  expect(JSON.stringify(chats[2].tools[1])).not.toContain("$ref")
  expect(chats[2].tools[0]).toEqual(plain)
})

test("a refusal that comes after the sign-in was renewed is mended too", async () => {
  answer = (_body, req) => (req.headers.get("authorization") === "Bearer tok" ? Response.json({}, { status: 401 }) : null)
  const res = await chat({ tools: [tool("update_draft", draft())] })
  expect(refreshed).toBe(1)
  expect(res.status).toBe(200)
  expect(chats).toHaveLength(3)
})

test("a refusal that goes on is handed back after the second ask", async () => {
  answer = () => Response.json({ error: { message: "tools[0].***.parameters contains cyclic $ref" } }, { status: 400 })
  const res = await chat({ tools: [tool("update_draft", draft())] })
  expect(res.status).toBe(400)
  expect(chats).toHaveLength(2)
})

test("a 400 that isn't about a cyclic $ref goes on without a second ask", async () => {
  answer = () => Response.json({ error: { message: "the request's content was refused" } }, { status: 400 })
  const res = await chat({ tools: [tool("update_draft", draft())] })
  expect(res.status).toBe(400)
  expect((await res.json()).error.message).toBe("the request's content was refused")
  expect(chats).toHaveLength(1)
})

test("a schema that names itself by # or by a path in its properties recurses too", () => {
  const whole = { type: "object", properties: { name: { type: "string" }, child: { $ref: "#", description: "one below" } } }
  expect(refsCycle(whole)).toBe(true)
  const cut = uncycled(whole)
  expect(JSON.stringify(cut)).not.toContain("$ref")
  expect(cut.properties.child.description).toBe("one below")
  expect(cut.properties.child.properties.name).toEqual({ type: "string" })

  const path = { type: "object", properties: { rows: { type: "array", items: { type: "object", properties: { rows: { $ref: "#/properties/rows" } } } } } }
  expect(refsCycle(path)).toBe(true)
  expect(JSON.stringify(uncycled(path))).not.toContain("$ref")

  // a value that may be anything isn't said to be an object where it is cut
  const json = { type: "object", properties: { v: { $ref: "#/$defs/J" } }, $defs: { J: { anyOf: [{ type: "string" }, { type: "array", items: { $ref: "#/$defs/J" } }] } } }
  let at = uncycled(json).properties.v
  for (let i = 0; i < 4; i++) at = at.anyOf[1].items
  expect(at).toEqual({})
})

test("one definition named twice, a pointer to nothing and a property called $ref are no cycle", () => {
  const point = { type: "object", properties: { x: { type: "number" } } }
  expect(refsCycle({ properties: { a: { $ref: "#/$defs/P" }, b: { $ref: "#/$defs/P" } }, $defs: { P: point } })).toBe(false)
  expect(refsCycle({ properties: { a: { $ref: "#/$defs/100%" }, b: { $ref: "other.json#/x" } } })).toBe(false)
  expect(refsCycle({ properties: { $ref: { type: "string" } } })).toBe(false)
})

test("definitions that name each other many times over stay small", () => {
  const kinds = Array.from({ length: 20 }, (_, i) => `K${i}`)
  const any = { type: "array", items: { anyOf: kinds.map((k) => ({ $ref: `#/$defs/${k}` })) } }
  const $defs = Object.fromEntries(kinds.map((k) => [k, { type: "object", properties: { text: { type: "string" }, children: any } }]))
  const page = { type: "object", properties: { children: any }, $defs }
  expect(refsCycle(page)).toBe(true)
  const cut = uncycled(page)
  expect(JSON.stringify(cut)).not.toContain("$ref")
  expect(JSON.stringify(cut).length).toBeLessThan(60_000)
  // two that name each other: four of them in all, however they take turns
  const pair = { type: "object", properties: { a: { $ref: "#/$defs/A" } }, $defs: {
    A: { type: "object", properties: { b: { $ref: "#/$defs/B" } } }, B: { type: "object", properties: { a: { $ref: "#/$defs/A" } } } } }
  expect(uncycled(pair).properties.a.properties.b.properties.a.properties.b).toEqual({ type: "object", properties: { a: { type: "object" } } })
  // each of the 20 kinds is still said once
  expect(cut.properties.children.items.anyOf).toHaveLength(20)
  expect(cut.properties.children.items.anyOf[19].properties.text).toEqual({ type: "string" })
})
