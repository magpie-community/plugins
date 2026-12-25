// Codex's compaction sends the whole history again with tools [], the exec
// and apply_patch calls in it as custom_tool_call items. Command Code
// answered it 400 "invalid_request_error", param "input", on
// deepseek/deepseek-v4.1-flash (plugins#2959, shiinakaze): one such pair is
// enough, the same history passes when the tools are offered, and as
// function calls it is compacted.
import { afterEach, expect, test } from "bun:test"
import { CommandCodePlugin, _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
  _internal.subsSeen.clear()
})

const OPEN = "deepseek/deepseek-v4.1-flash"

// send gives body to the plugin's fetch and answers what went out
async function send(path, body, base = "https://api.commandcode.ai/provider/v1") {
  let seen
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url
    if (new URL(url).pathname.endsWith(path)) {
      const raw = init.body ?? (await input.text())
      seen = { raw, json: JSON.parse(raw) }
    }
    return Response.json({ id: "r1", status: "completed", output: [], choices: [{ message: { content: "ok" } }] })
  }
  const hooks = await CommandCodePlugin({})
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "cc_test", metadata: { plan: "GOAT" } }))
  await loader.fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  return seen
}

const SCRIPT = 'const r = await tools.exec_command({cmd: "ls \\"a b\\""})\ntext(r.output)'
const ASK = { type: "message", role: "user", content: [{ type: "input_text", text: "Create a handoff summary" }] }
const IMG = { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" }
// the history as Codex sends it in its compaction
const HISTORY = [
  { type: "message", role: "user", content: [{ type: "input_text", text: "list the files" }] },
  { type: "function_call", call_id: "f1", name: "wait", arguments: '{"cell_id":"1"}' },
  { type: "function_call_output", call_id: "f1", output: "done" },
  { type: "custom_tool_call", id: "ctc_01", status: "completed", call_id: "c1", name: "exec", input: SCRIPT },
  { type: "custom_tool_call_output", id: "ctco_01", call_id: "c1", output: [{ type: "input_text", text: "Script completed\n" }, { type: "input_text", text: "a b" }] },
  { type: "custom_tool_call", call_id: "c2", name: "apply_patch", input: "*** Begin Patch" },
  { type: "custom_tool_call_output", call_id: "c2", output: "Success" },
  { type: "custom_tool_call", call_id: "c3", name: "exec", input: "" },
  { type: "custom_tool_call_output", call_id: "c3", output: [{ type: "input_text", text: "seen" }, IMG] },
  ASK,
]
const AS_FUNCTIONS = [
  HISTORY[0],
  HISTORY[1],
  HISTORY[2],
  { type: "function_call", status: "completed", call_id: "c1", name: "exec", arguments: JSON.stringify({ input: SCRIPT }) },
  { type: "function_call_output", call_id: "c1", output: "Script completed\na b" },
  { type: "function_call", call_id: "c2", name: "apply_patch", arguments: '{"input":"*** Begin Patch"}' },
  { type: "function_call_output", call_id: "c2", output: "Success" },
  { type: "function_call", call_id: "c3", name: "exec", arguments: '{"input":""}' },
  { type: "function_call_output", call_id: "c3", output: [{ type: "input_text", text: "seen" }, IMG] },
  ASK,
]

test("Codex's compaction, its history and no tools, has the custom calls as function calls", async () => {
  for (const tools of [{ tools: [], tool_choice: "auto" }, { tools: null }, {}]) {
    const body = { model: OPEN, instructions: "You are Codex", input: HISTORY, stream: true, store: false, ...tools }
    const was = JSON.stringify(body)
    const { json } = await send("/responses", body)
    expect(json).toEqual({ ...body, input: AS_FUNCTIONS })
    expect(JSON.stringify(body)).toBe(was)
  }
  for (const model of ["moonshotai/Kimi-K3", "xai/grok-4.7", "google/gemini-3.8-flash"])
    expect((await send("/responses", { model, input: HISTORY, tools: [] })).json.input).toEqual(AS_FUNCTIONS)
})

test("a Muse model's tools left out for tool_choice none leave no custom call behind", async () => {
  const tools = [{ type: "custom", name: "exec" }]
  const { json } = await send("/responses", { model: "meta/muse-spark-1.3", input: HISTORY, tools, tool_choice: "none" })
  expect(json).toEqual({ model: "meta/muse-spark-1.3", input: AS_FUNCTIONS, tool_choice: "none" })
})

test("a request that offers tools, and OpenAI's models, keep the custom calls as they came", async () => {
  const tools = [{ type: "custom", name: "exec", description: "run", format: { type: "text" } }]
  const offered = { model: OPEN, input: HISTORY, tools }
  expect((await send("/responses", offered)).raw).toBe(JSON.stringify(offered))
  for (const model of ["gpt-6-luna", "openai/gpt-6-sol"]) {
    const own = { model, input: HISTORY, tools: [] }
    expect((await send("/responses", own)).raw).toBe(JSON.stringify(own))
  }
})

test("a request without custom calls, or whose input is a text, goes as it came", async () => {
  for (const input of [HISTORY.slice(0, 3), "hi"]) {
    const body = { model: OPEN, input, tools: [] }
    expect((await send("/responses", body)).raw).toBe(JSON.stringify(body))
  }
  const chat = { model: OPEN, messages: [{ role: "user", content: "custom_tool_call" }], input: HISTORY }
  expect((await send("/chat/completions", chat)).json.input).toEqual(HISTORY)
})
