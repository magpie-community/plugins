import { expect, test } from "bun:test"
import { check, run } from "../../scripts/middleware.mjs"
import * as middleware from "./codex-image-history.middleware.js"

check(import.meta.dir, middleware)

const current = "01a26400-0000-7000-8000-000000000001"
const past = "01a26300-0000-7000-8000-000000000001"
const image = { type: "input_image", image_url: "data:image/png;base64,IDENTICAL" }
const ctx = { agent: "codex", protocol: "responses" }
const message = (owner, parts = [image]) => ({
  type: "message", role: "user", content: structuredClone(parts),
  internal_chat_message_metadata_passthrough: { turn_id: owner }
})
const request = () => ({
  model: "example-model", store: false, client_metadata: { turn_id: current },
  input: [message(past), message(current, [{ type: "input_text", text: "Continue" }])]
})
const apply = async (body, options = {}, context = {}) => (await run(middleware, {
  request: body, ctx: { ...ctx, ...context }, options: { mode: "enforce", ...options }
})).request

test("same image reread and every tool step in the current turn stay", async () => {
  const body = request()
  body.input[1].content.push(structuredClone(image))
  body.input.push(
    { type: "function_call", call_id: "read-image", name: "view_image", arguments: "{}" },
    { type: "function_call_output", call_id: "read-image", output: [image], internal_chat_message_metadata_passthrough: { turn_id: current } },
    message(current, [{ type: "input_text", text: "Also check the second image" }]),
    { type: "function_call_output", call_id: "read-image-2", output: [image], internal_chat_message_metadata_passthrough: { turn_id: current } }
  )
  const result = await apply(body)
  expect(result.input[0].content[0].type).toBe("input_text")
  expect(result.input.slice(1)).toEqual(body.input.slice(1))
})

test("root-task images stay in a child turn", async () => {
  const body = request()
  body.client_metadata.root_turn_id = past
  expect(await apply(body)).toEqual(body)
})

test("latest user message is preserved even with conflicting ownership", async () => {
  const body = request()
  body.input[1] = message(past)
  expect((await apply(body)).input[1]).toEqual(body.input[1])
})

test("legacy timestamp inference requires opt in and protects latest user", async () => {
  const body = request()
  delete body.input[0].internal_chat_message_metadata_passthrough
  body.input[0].id = "msg_" + past
  expect(await apply(body)).toEqual(body)
  expect((await apply(body, { legacyTimestamps: true })).input[0].content[0].type).toBe("input_text")
  body.input[1] = { ...body.input[0], id: "msg_" + past }
  expect((await apply(body, { legacyTimestamps: true })).input[1]).toEqual(body.input[1])
})

test("legacy five-second margin protects queued current images", async () => {
  const body = request()
  delete body.input[0].internal_chat_message_metadata_passthrough
  body.input[0].id = "msg_01a263ff-ffff-7000-8000-000000000001"
  expect(await apply(body, { legacyTimestamps: true })).toEqual(body)
})

test("nested turn metadata is accepted as JSON or an object", async () => {
  for (const nested of [{ turn_id: current }, JSON.stringify({ turn_id: current })]) {
    const body = request()
    body.client_metadata = { "x-codex-turn-metadata": nested }
    expect((await apply(body)).input[0].content[0].type).toBe("input_text")
  }
})

test("missing or malformed current metadata preserves the request", async () => {
  for (const metadata of [{}, { "x-codex-turn-metadata": "broken json" }, { turn_id: 17 }]) {
    const body = request()
    body.client_metadata = metadata
    expect(await apply(body)).toEqual(body)
  }
})

test("text checkpoint and context-management compaction preserve all images", async () => {
  const textBody = request()
  textBody.input.push(message(current, [{ type: "input_text", text: "You are performing a CONTEXT CHECKPOINT COMPACTION. Summarize." }]))
  expect(await apply(textBody)).toEqual(textBody)
  const managed = request()
  managed.context_management = [{ type: "compaction", compact_threshold: 50000 }]
  expect(await apply(managed)).toEqual(managed)
})

test("an older quoted checkpoint prompt does not disable filtering", async () => {
  const body = request()
  body.input[0].content.unshift({ type: "input_text", text: "You are performing a CONTEXT CHECKPOINT COMPACTION." })
  expect((await apply(body)).input[0].content[1].type).toBe("input_text")
})

test("other agents, protocols, disabled mode and session exclusions pass through", async () => {
  const body = request()
  expect(await apply(body, {}, { agent: "dsh" })).toEqual(body)
  expect(await apply(body, {}, { protocol: "chat" })).toEqual(body)
  expect(await apply(body, { enabled: false })).toEqual(body)
  expect(await apply(body, { mode: "invalid" })).toEqual(body)
  expect(await apply(body, { sessions: ["another-session"] })).toEqual(body)
})

test("transform is immutable, deterministic and keeps call pairing", async () => {
  const body = request()
  body.input.push({ type: "function_call", id: "call-item", call_id: "call-1", name: "tool", arguments: "{}" },
    { type: "function_call_output", id: "result-item", call_id: "call-1", output: "result" })
  const before = structuredClone(body)
  const result = await apply(body)
  expect(body).toEqual(before)
  expect(result.input.slice(-2)).toEqual(body.input.slice(-2))
  expect(await apply(body)).toEqual(result)
  expect(await apply(result)).toEqual(result)
})

test("input strings, null entries and output strings remain valid", async () => {
  expect(await apply({ input: "hello" })).toEqual({ input: "hello" })
  const body = request()
  body.input.push(null, { type: "function_call_output", call_id: "x", output: "input_image" })
  expect((await apply(body)).input.slice(-2)).toEqual(body.input.slice(-2))
})

test("the earlier probe marker in history has no special behavior", async () => {
  const body = request()
  body.input[0].content.unshift({ type: "input_text", text: "__history_image_middleware_probe__" })
  const result = await run(middleware, { request: body, ctx, options: { mode: "enforce" } })
  expect(result.reject).toBeUndefined()
  expect(result.request.input[0].content[1].type).toBe("input_text")
})

test("processing errors fall back to the original request", () => {
  const body = request()
  const broken = { ...ctx, get options() { throw new Error("unavailable options") } }
  expect(middleware.onRequest(body, broken)).toBeUndefined()
})

test("existing local paths are kept in placeholders", async () => {
  for (const path of ["/tmp/diagram.png", "/home/example/a picture.jpg", "C:\\Images\\diagram.png"]) {
    const body = request()
    body.input[0].content.unshift({ type: "input_text", text: path })
    expect((await apply(body)).input[0].content[1].text).toContain(path)
  }
})

test("optional logs contain counts rather than message content or identifiers", () => {
  const body = request()
  body.client_metadata.thread_id = "private-session"
  body.input[0].content.unshift({ type: "input_text", text: "private-message-content" })
  const logged = []
  const original = console.log
  try {
    console.log = text => logged.push(text)
    middleware.onRequest(body, { ...ctx, options: { mode: "observe", log: true } })
  } finally { console.log = original }
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain('"removed":1')
  expect(logged[0]).not.toContain("private-session")
  expect(logged[0]).not.toContain("private-message-content")
})
