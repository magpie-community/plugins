import { afterEach, expect, test } from "bun:test"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
})

async function send(path, body, extraHeaders = {}) {
  let seen
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url
    const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined))
    if (url.includes("/whoami")) return Response.json({ plan: "Pro" })
    const raw = init.body ?? (input instanceof Request ? await input.text() : undefined)
    seen = { url, headers, raw, json: typeof raw === "string" ? JSON.parse(raw) : raw }
    return Response.json({ id: "r1", status: "completed", output: [] })
  }
  const hooks = await CommandCodePlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "cc_test", metadata: { plan: "Pro" } }))
  const payload = JSON.stringify(body)
  await loader.fetch(`https://api.commandcode.ai${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)), ...extraHeaders },
    body: payload,
  })
  return seen
}

const TOOLS = [{ type: "function", name: "example_counter", parameters: { type: "object", properties: {} } }]
const HISTORY = [
  { role: "user", content: [{ type: "input_text", text: "hi" }] },
  { type: "function_call", call_id: "c1", name: "example_counter", arguments: "{}" },
  { type: "function_call_output", call_id: "c1", output: "3" },
]

test("drops tools on MUSE Responses when tool_choice is none, keeping tool_choice and history (plugins#2633)", async () => {
  for (const model of ["meta/muse-ember-1.1", "meta/muse-spark-1.2-contributor"]) {
    const seen = await send("/v1/responses", { model, input: HISTORY, tools: TOOLS, tool_choice: "none" })
    expect(seen.json.tool_choice).toBe("none")
    expect("tools" in seen.json).toBe(false)
    expect(seen.json.input).toEqual(HISTORY)
    expect(seen.headers.has("content-length")).toBe(false)
  }
})

test("leaves normal tool use and non-MUSE or chat requests untouched (plugins#2633)", async () => {
  const auto = await send("/v1/responses", { model: "meta/muse-ember-1.1", input: HISTORY, tools: TOOLS, tool_choice: "auto" })
  expect(auto.json.tools).toEqual(TOOLS)
  expect(auto.headers.has("content-length")).toBe(true)

  const other = await send("/v1/responses", { model: "gpt-6-luna", input: HISTORY, tools: TOOLS, tool_choice: "none" })
  expect(other.json.tools).toEqual(TOOLS)
  expect(other.headers.has("content-length")).toBe(true)
})
