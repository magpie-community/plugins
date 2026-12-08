import { describe, expect, test } from "bun:test"
import { encodeReply, errorResponse } from "../messages-out.mjs"
import { Refusal, shapeRefusal } from "../refusal.mjs"
import { stepUsage, usageEventOf, usageOf } from "../live.mjs"
import { fakeSteps, failBeforeStart, SCRIPTS } from "./fixtures/step-source.mjs"

const CONTEXT = { id: "msg_test", model: "gemini-test", stream: false }
const UNAVAILABLE_USAGE = {
  input_tokens: 0,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  magpie_cache_unknown: true,
}

function parseFrames(text) {
  return text.split("\n\n").filter(Boolean).map((raw) => {
    let event = ""
    const data = []
    for (const line of raw.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim()
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
    }
    return { event, data, value: data.length ? JSON.parse(data.join("\n")) : null }
  })
}

function messageFromFrames(frames) {
  const events = frames.filter((item) => item.event !== "ping")
  const start = events.find((item) => item.event === "message_start")
  expect(start).toBeDefined()
  const message = structuredClone(start.value.message)
  const blocks = new Map()

  for (const item of events) {
    if (item.event === "content_block_start") {
      blocks.set(item.value.index, { ...structuredClone(item.value.content_block), json: "" })
    } else if (item.event === "content_block_delta") {
      const block = blocks.get(item.value.index)
      expect(block).toBeDefined()
      if (item.value.delta.type === "text_delta") {
        block.text += item.value.delta.text
      } else if (item.value.delta.type === "thinking_delta") {
        block.thinking += item.value.delta.thinking
      } else if (item.value.delta.type === "signature_delta") {
        block.signature = (block.signature ?? "") + item.value.delta.signature
      } else if (item.value.delta.type === "input_json_delta") {
        block.json += item.value.delta.partial_json
      } else {
        throw new Error(`unknown delta ${item.value.delta.type}`)
      }
    } else if (item.event === "content_block_stop") {
      const block = blocks.get(item.value.index)
      expect(block).toBeDefined()
      if (block.type === "tool_use" && block.json) block.input = JSON.parse(block.json)
      delete block.json
    } else if (item.event === "message_delta") {
      message.stop_reason = item.value.delta.stop_reason
      message.stop_sequence = item.value.delta.stop_sequence
      message.usage = { ...message.usage, ...structuredClone(item.value.usage) }
    }
  }

  message.content = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block)
  return message
}

function mergedUsage(frames) {
  const start = frames.find((item) => item.event === "message_start").value.message.usage
  const delta = frames.find((item) => item.event === "message_delta").value.usage
  return { ...start, ...delta }
}

function expectNoLoneSurrogateEscapes(raw) {
  expect(raw.match(/\\u[dD][89a-fA-F][0-9a-fA-F]{2}/g) ?? []).toEqual([])
}

function trackedSteps(events) {
  const state = { nextCalls: 0, returnCalls: 0, finallyRan: false }
  const gen = (async function* () {
    try {
      for (const item of events) {
        if (typeof item === "function") {
          const value = await item()
          if (value) yield value
        } else {
          yield item
        }
      }
    } finally {
      state.finallyRan = true
    }
  })()
  return {
    state,
    iterator: {
      [Symbol.asyncIterator]() { return this },
      next() {
        state.nextCalls++
        return gen.next()
      },
      return(value) {
        state.returnCalls++
        return gen.return(value)
      },
    },
  }
}

function expectNoChatFrames(text) {
  expect(text).not.toContain("[DONE]")
  expect(text).not.toContain("chat.completion")
  expect(text).not.toContain("choices")
}

async function replyBoth(events, options) {
  const jsonResponse = await encodeReply({ ...CONTEXT, stream: false }, fakeSteps(events), options)
  expect(jsonResponse.status).toBe(200)
  const jsonMessage = await jsonResponse.json()

  const sseResponse = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events), options)
  expect(sseResponse.status).toBe(200)
  expect(sseResponse.headers.get("Content-Type")).toBe("text/event-stream")
  expect(sseResponse.headers.get("Cache-Control")).toBe("no-cache")
  const text = await sseResponse.text()
  expectNoChatFrames(text)
  const frames = parseFrames(text)
  return { jsonMessage, frames, sseMessage: messageFromFrames(frames), text }
}

describe("Messages reply encoding", () => {
  test("stops in visible text across chunks, not inside thinking, and never emits later calls", async () => {
    const { jsonMessage, sseMessage, frames } = await replyBoth([
      { kind: "thinking", delta: "<END>" },
      { kind: "text", delta: "你好🌏<E" },
      { kind: "usage", input: 9, output: 2, state: "observed" },
      { kind: "text", delta: "ND>hidden! later" },
      ...SCRIPTS.toolBatch,
    ], { stopSequences: ["!", "<END>"] })
    expect(sseMessage).toEqual(jsonMessage)
    expect(jsonMessage).toMatchObject({ stop_reason: "stop_sequence", stop_sequence: "<END>", usage: { input_tokens: 9 } })
    expect(jsonMessage.content).toEqual([{ type: "thinking", thinking: "<END>", signature: "" }, { type: "text", text: "你好🌏" }])
    expect(frames.at(-1).event).toBe("message_stop")
  })

  test("releases a partial stop prefix before a different block or normal end", async () => {
    const { jsonMessage, sseMessage } = await replyBoth([
      { kind: "text", delta: "a<" }, { kind: "thinking", delta: "x" },
      { kind: "text", delta: "END>b<EN" }, { kind: "end", stop: "end_turn" },
    ], { stopSequences: ["<END>"] })
    expect(sseMessage).toEqual(jsonMessage)
    expect(jsonMessage.content.map((block) => block.text ?? block.thinking)).toEqual(["a<", "x", "END>b<EN"])
    expect(jsonMessage).toMatchObject({ stop_reason: "end_turn", stop_sequence: null })
  })

  test("overlapping stops choose the earliest text position regardless of chunk boundaries", async () => {
    for (const [pieces, prefix, winner] of [[["ab", "c"], "", "abc"], [["ab"], "a", "b"], [["a", "bc"], "", "abc"]]) {
      const { jsonMessage, sseMessage } = await replyBoth([
        ...pieces.map((delta) => ({ kind: "text", delta })), { kind: "end", stop: "end_turn" },
      ], { stopSequences: ["b", "abc"] })
      expect(sseMessage).toEqual(jsonMessage)
      expect(jsonMessage.content.map((block) => block.text).join("")).toBe(prefix)
      expect(jsonMessage).toMatchObject({ stop_reason: "stop_sequence", stop_sequence: winner })
    }
  })
  for (const name of ["text", "thinkingThenText", "toolBatch", "usageUnavailable"]) {
    test(`${name}: JSON and SSE carry the same message`, async () => {
      const { jsonMessage, frames, sseMessage } = await replyBoth(SCRIPTS[name])
      expect(sseMessage).toEqual(jsonMessage)
      expect(frames.filter((item) => item.event !== "ping").map((item) => item.event).at(-1)).toBe("message_stop")
      expect(frames.some((item) => item.event === "message_delta")).toBe(true)
    })
  }

  test("block order, indices and stop reason follow the stream", async () => {
    const { frames, jsonMessage } = await replyBoth(SCRIPTS.toolBatch)
    const events = frames.filter((item) => item.event !== "ping")
    expect(events.map((item) => item.event)).toEqual([
      "message_start",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "message_delta",
      "message_stop",
    ])
    expect(events.filter((item) => item.event === "content_block_start").map((item) => item.value.index)).toEqual([0, 1, 2])
    expect(jsonMessage.stop_reason).toBe("tool_use")
    expect(jsonMessage.content.map((block) => block.type)).toEqual(["text", "tool_use", "tool_use"])
  })

  test("tool_use starts empty and input_json_delta re-parses as one exact object", async () => {
    const { frames, jsonMessage } = await replyBoth(SCRIPTS.toolBatch)
    const toolStarts = frames.filter((item) => item.event === "content_block_start" && item.value.content_block.type === "tool_use")
    expect(toolStarts.map((item) => item.value.content_block.input)).toEqual([{}, {}])

    const deltas = frames.filter((item) => item.event === "content_block_delta" && item.value.delta.type === "input_json_delta")
    expect(deltas).toHaveLength(2)
    for (const delta of deltas) {
      expect(delta.value.delta.partial_json).not.toContain("\n")
      expect(() => JSON.parse(delta.value.delta.partial_json)).not.toThrow()
    }

    const original = SCRIPTS.toolBatch.find((event) => event.kind === "tools").calls[0].input
    const encoded = deltas[0].value.delta.partial_json
    expect(JSON.parse(encoded).input).toBe(original.input)
    expect(JSON.parse(encoded).input).toContain("\n")
    expect(JSON.parse(encoded).input.endsWith("  \n*** End Patch\n")).toBe(true)
    expect(jsonMessage.content[1]).toEqual({ type: "tool_use", id: "call_1", name: "apply_patch", input: original })
  })

  test("message_start has the requested id and model; stop_sequence is null", async () => {
    const { frames, jsonMessage } = await replyBoth(SCRIPTS.text)
    const start = frames.find((item) => item.event === "message_start").value.message
    expect(start.id).toBe(CONTEXT.id)
    expect(start.model).toBe(CONTEXT.model)
    expect(start.type).toBe("message")
    expect(start.role).toBe("assistant")
    expect(jsonMessage.stop_sequence).toBeNull()
  })

  test("a missing stream flag means a buffered JSON reply", async () => {
    const response = await encodeReply({ id: CONTEXT.id, model: CONTEXT.model }, fakeSteps(SCRIPTS.text))
    expect(response.headers.get("Content-Type")).toBe("application/json")
    expect((await response.json()).content).toEqual([{ type: "text", text: "Hello, world." }])
  })

  test("observed usage uses Anthropic names without counting thinking twice", async () => {
    const { jsonMessage } = await replyBoth(SCRIPTS.text)
    expect(jsonMessage.usage).toEqual({
      input_tokens: 120,
      cache_read_input_tokens: 40,
      cache_creation_input_tokens: 0,
      output_tokens: 5,
    })
  })

  test("unavailable usage is not reported as an observed zero", async () => {
    const { jsonMessage, frames } = await replyBoth(SCRIPTS.usageUnavailable)
    expect(jsonMessage.usage).toEqual(UNAVAILABLE_USAGE)
    expect(mergedUsage(frames)).toEqual(jsonMessage.usage)
    expect(jsonMessage.usage.magpie_cache_unknown).toBe(true)
  })

  test("a thinking-only end_turn with unavailable usage is not magpie's counted-nothing empty reply", async () => {
    const events = [
      { kind: "thinking", delta: "only a thought" },
      { kind: "usage", input: 0, cacheRead: 0, cacheWrite: 0, output: 0, state: "unavailable" },
      { kind: "end", stop: "end_turn" },
    ]
    const { jsonMessage, frames } = await replyBoth(events)
    const merged = mergedUsage(frames)
    expect(jsonMessage.usage).toEqual(UNAVAILABLE_USAGE)
    expect(merged).toEqual(jsonMessage.usage)
    expect(jsonMessage.content.map((block) => block.type)).toEqual(["thinking"])

    const usage = merged
    const uncounted = usage.input_tokens + usage.output_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens === 0
    const saidAnything = jsonMessage.content.some((block) => block.type !== "thinking")
    const answersNothing = jsonMessage.stop_reason !== "length" && jsonMessage.stop_reason !== "filter"
    expect(uncounted).toBe(false)
    expect(saidAnything).toBe(false)
    expect(answersNothing).toBe(true)
  })

  test("thinking blocks carry an empty signature when the stepSource gives none", async () => {
    const { jsonMessage, frames } = await replyBoth(SCRIPTS.thinkingThenText)
    expect(jsonMessage.content[0]).toEqual({ type: "thinking", thinking: "Let me think.", signature: "" })
    const start = frames.find((item) => item.event === "content_block_start" && item.value.content_block.type === "thinking")
    expect(start.value.content_block.signature).toBe("")
  })

  test("an empty thinking delta with an empty signature starts no block", async () => {
    const events = [
      { kind: "thinking", delta: "", signature: "" },
      { kind: "text", delta: "ok" },
      { kind: "end", stop: "end_turn" },
    ]
    const { jsonMessage } = await replyBoth(events)
    expect(jsonMessage.content).toEqual([{ type: "text", text: "ok" }])
  })

  test("max_tokens stop is passed through", async () => {
    const events = [
      { kind: "text", delta: "cut" },
      { kind: "usage", input: 3, cacheRead: 0, cacheWrite: 0, output: 1, state: "observed" },
      { kind: "end", stop: "max_tokens" },
    ]
    const { jsonMessage, sseMessage } = await replyBoth(events)
    expect(jsonMessage.stop_reason).toBe("max_tokens")
    expect(sseMessage).toEqual(jsonMessage)
  })

  test("Chinese and emoji split at a surrogate boundary survive both encodings", async () => {
    const emoji = "🌏"
    const events = [
      { kind: "text", delta: "你好，" },
      { kind: "text", delta: "世界" },
      { kind: "text", delta: emoji.slice(0, 1) },
      { kind: "text", delta: emoji.slice(1) + "！" },
      { kind: "end", stop: "end_turn" },
    ]
    const { jsonMessage, sseMessage } = await replyBoth(events)
    expect(jsonMessage.content).toEqual([{ type: "text", text: "你好，世界🌏！" }])
    expect(sseMessage).toEqual(jsonMessage)
  })

  test("a text surrogate pair split across events never appears as two lone wire escapes", async () => {
    const emoji = "🌏"
    const events = [
      { kind: "text", delta: emoji.slice(0, 1) },
      { kind: "text", delta: emoji.slice(1) + "！" },
      { kind: "end", stop: "end_turn" },
    ]
    const sse = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events))
    const frames = parseFrames(await sse.text()).filter(
      (item) => item.event === "content_block_delta" && item.value.delta.type === "text_delta",
    )
    for (const item of frames) expectNoLoneSurrogateEscapes(item.data.join("\n"))
    expect(frames.map((item) => item.value.delta.text).join("")).toBe(`${emoji}！`)
  })

  test("a thinking surrogate pair split across events never appears as two lone wire escapes", async () => {
    const emoji = "🌏"
    const events = [
      { kind: "thinking", delta: `想${emoji.slice(0, 1)}` },
      { kind: "thinking", delta: `${emoji.slice(1)}完` },
      { kind: "text", delta: "ok" },
      { kind: "end", stop: "end_turn" },
    ]
    const json = await (await encodeReply({ ...CONTEXT, stream: false }, fakeSteps(events))).json()
    expect(json.content[0]).toEqual({ type: "thinking", thinking: `想${emoji}完`, signature: "" })

    const sse = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events))
    const frames = parseFrames(await sse.text()).filter(
      (item) => item.event === "content_block_delta" && item.value.delta.type === "thinking_delta",
    )
    for (const item of frames) expectNoLoneSurrogateEscapes(item.data.join("\n"))
    expect(frames.map((item) => item.value.delta.thinking).join("")).toBe(`想${emoji}完`)
  })

  test("an orphan high surrogate is flushed when its block closes", async () => {
    const emoji = "🌏"
    const events = [
      { kind: "text", delta: emoji.slice(0, 1) },
      { kind: "end", stop: "end_turn" },
    ]
    const json = await (await encodeReply({ ...CONTEXT, stream: false }, fakeSteps(events))).json()
    expect(json.content).toEqual([{ type: "text", text: emoji.slice(0, 1) }])
  })
})

describe("Messages failures", () => {
  test("a refusal before the first event keeps HTTP status and headers", async () => {
    const refusal = new Refusal(429, "quota exhausted", { headers: { "Retry-After": "9" } })
    for (const stream of [false, true]) {
      const response = await encodeReply({ ...CONTEXT, stream }, fakeSteps(failBeforeStart(refusal)))
      expect(response.status).toBe(429)
      expect(response.headers.get("Content-Type")).toBe("application/json")
      expect(response.headers.get("Retry-After")).toBe("9")
      expect(await response.json()).toEqual({
        type: "error",
        error: { type: "rate_limit_error", message: "quota exhausted" },
      })
    }
  })

  test("a shape refusal keeps X-Magpie-Shape-Refused", async () => {
    const response = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(failBeforeStart(shapeRefusal("audio is not supported"))))
    expect(response.status).toBe(400)
    expect(response.headers.get("X-Magpie-Shape-Refused")).toBe("1")
    expect(await response.json()).toEqual({
      type: "error",
      error: { type: "invalid_request_error", message: "audio is not supported" },
    })
  })

  test("errorResponse preserves status and headers", async () => {
    const refusal = new Refusal(401, "sign in again", { headers: { "X-Magpie-Sign-In": "expired" } })
    const response = errorResponse(refusal)
    expect(response.status).toBe(401)
    expect(response.headers.get("X-Magpie-Sign-In")).toBe("expired")
    expect(await response.json()).toEqual({
      type: "error",
      error: { type: "authentication_error", message: "sign in again" },
    })
  })

  test("errorResponse rejects the started form instead of inventing an HTTP response", () => {
    expect(() => errorResponse(new Refusal(429, "rate limit"), { started: true })).toThrow(/started/)
  })

  test("an error after start becomes an SSE error frame, never a successful stop", async () => {
    const response = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(SCRIPTS.errorAfterStart))
    expect(response.status).toBe(200)
    const text = await response.text()
    expectNoChatFrames(text)
    const frames = parseFrames(text)
    const events = frames.map((item) => item.event)
    expect(events).toContain("error")
    expect(events).not.toContain("message_delta")
    expect(events).not.toContain("message_stop")
    expect(frames.find((item) => item.event === "error").value).toEqual({
      type: "error",
      error: { type: "api_error", message: "agy terminal exited", status: 502 },
    })
  })

  test("an SSE error frame carries the refusal status inside error", async () => {
    const events = [
      { kind: "text", delta: "partial" },
      { kind: "error", refusal: new Refusal(401, "sign in again", { headers: { "X-Magpie-Sign-In": "expired" } }) },
    ]
    const response = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events))
    const frames = parseFrames(await response.text())
    expect(frames.find((item) => item.event === "error").value.error).toEqual({
      type: "authentication_error",
      message: "sign in again",
      status: 401,
    })
  })

  test("an error after start stays an HTTP error when not streaming", async () => {
    const response = await encodeReply({ ...CONTEXT, stream: false }, fakeSteps(SCRIPTS.errorAfterStart))
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({
      type: "error",
      error: { type: "api_error", message: "agy terminal exited" },
    })
  })

  test("an iterator that ends without a stop is a failure", async () => {
    const events = [{ kind: "text", delta: "unfinished" }]
    const buffered = await encodeReply({ ...CONTEXT, stream: false }, fakeSteps(events))
    expect(buffered.status).toBe(502)

    const streamed = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events))
    const frames = parseFrames(await streamed.text())
    expect(frames.some((item) => item.event === "error")).toBe(true)
    expect(frames.some((item) => item.event === "message_stop")).toBe(false)
  })

  test("tool_use blocks with end_turn fail as a step failure", async () => {
    const events = [
      { kind: "tools", calls: [{ id: "call_1", name: "exec_command", input: { cmd: "pwd" } }] },
      { kind: "end", stop: "end_turn" },
    ]
    const buffered = await encodeReply({ ...CONTEXT, stream: false }, fakeSteps(events))
    expect(buffered.status).toBe(502)
    expect((await buffered.json()).error.message).toMatch(/end_turn after emitting tool_use/)

    const streamed = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events))
    const frames = parseFrames(await streamed.text())
    expect(frames.find((item) => item.event === "error").value.error.status).toBe(502)
    expect(frames.some((item) => item.event === "message_stop")).toBe(false)
  })

  test("tool_use stop without a tool_use block fails as a step failure", async () => {
    const events = [
      { kind: "text", delta: "no call" },
      { kind: "end", stop: "tool_use" },
    ]
    const buffered = await encodeReply({ ...CONTEXT, stream: false }, fakeSteps(events))
    expect(buffered.status).toBe(502)
    expect((await buffered.json()).error.message).toMatch(/tool_use without emitting a tool_use block/)

    const streamed = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events))
    const frames = parseFrames(await streamed.text())
    expect(frames.find((item) => item.event === "error").value.error.status).toBe(502)
    expect(frames.some((item) => item.event === "message_stop")).toBe(false)
  })

  test("a tool batch is validated whole before any tool_use block is emitted", async () => {
    const events = [
      {
        kind: "tools",
        calls: [
          { id: "call_1", name: "ok_tool", input: { a: 1 } },
          { id: "call_2", name: "", input: { b: 2 } },
        ],
      },
      { kind: "end", stop: "tool_use" },
    ]
    const streamed = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events))
    const frames = parseFrames(await streamed.text())
    expect(frames.filter((item) => item.event === "content_block_start")).toEqual([])
    expect(frames.find((item) => item.event === "error").value.error.status).toBe(502)
  })
})

describe("Messages stream handling", () => {
  test("idle time sends ping frames and they do not change the message", async () => {
    const events = [
      { kind: "text", delta: "a" },
      () => new Promise((resolve) => setTimeout(() => resolve({ kind: "text", delta: "b" }), 45)),
      { kind: "end", stop: "end_turn" },
    ]
    const response = await encodeReply({ ...CONTEXT, stream: true }, fakeSteps(events), { pingIntervalMs: 10 })
    const text = await response.text()
    const frames = parseFrames(text)
    expect(frames.some((item) => item.event === "ping")).toBe(true)
    expect(frames.filter((item) => item.event === "ping").every((item) => item.value.type === "ping")).toBe(true)
    expect(messageFromFrames(frames).content).toEqual([{ type: "text", text: "ab" }])
  })

  test("abort stops iteration and closes the stream without a success stop", async () => {
    async function* slow() {
      yield { kind: "text", delta: "before" }
      await new Promise((resolve) => setTimeout(resolve, 100))
      yield { kind: "text", delta: "after" }
      yield { kind: "end", stop: "end_turn" }
    }
    const controller = new AbortController()
    const response = await encodeReply({ ...CONTEXT, stream: true, signal: controller.signal }, slow())
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ""
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
      }
    })()
    setTimeout(() => controller.abort(), 10)
    await Promise.race([
      reading,
      new Promise((_, reject) => setTimeout(() => reject(new Error("abort did not close the stream")), 500)),
    ])
    const frames = parseFrames(text)
    expect(frames.some((item) => item.event === "message_start")).toBe(true)
    expect(frames.some((item) => item.event === "message_delta")).toBe(false)
    expect(frames.some((item) => item.event === "message_stop")).toBe(false)
    expect(text).not.toContain("after")
  })
})

describe("Messages lifecycle", () => {
  test("a failed message_start creates no ping timer", async () => {
    const origSetInterval = globalThis.setInterval
    const origClearInterval = globalThis.clearInterval
    const active = new Set()
    let created = 0
    globalThis.setInterval = (fn, ms, ...args) => {
      created++
      const id = origSetInterval(fn, ms, ...args)
      active.add(id)
      return id
    }
    globalThis.clearInterval = (id) => {
      active.delete(id)
      return origClearInterval(id)
    }
    try {
      const badId = { toJSON() { throw new Error("unserializable id") } }
      const response = await encodeReply(
        { ...CONTEXT, id: badId, stream: true },
        fakeSteps([{ kind: "text", delta: "hi" }, { kind: "end", stop: "end_turn" }]),
        { pingIntervalMs: 1 },
      )
      await response.text().catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(created).toBe(0)
      expect(active.size).toBe(0)
    } finally {
      globalThis.setInterval = origSetInterval
      globalThis.clearInterval = origClearInterval
      for (const id of active) origClearInterval(id)
    }
  })

  test("a pre-aborted signal returns 499 without calling next and returns the iterator once", async () => {
    const controller = new AbortController()
    controller.abort()
    const tracked = trackedSteps([{ kind: "text", delta: "hi" }])
    const response = await encodeReply({ ...CONTEXT, stream: false, signal: controller.signal }, tracked.iterator)
    expect(response.status).toBe(499)
    expect(tracked.state.nextCalls).toBe(0)
    expect(tracked.state.returnCalls).toBe(1)
  })

  test("a pre-start error event returns the iterator once", async () => {
    const tracked = trackedSteps([{ kind: "error", refusal: new Refusal(503, "busy") }])
    const response = await encodeReply({ ...CONTEXT, stream: true }, tracked.iterator)
    expect(response.status).toBe(503)
    expect(tracked.state.returnCalls).toBe(1)
  })

  test("a pre-start throw returns the iterator once", async () => {
    const state = { nextCalls: 0, returnCalls: 0 }
    const iterator = {
      [Symbol.asyncIterator]() { return this },
      async next() {
        state.nextCalls++
        throw new Refusal(502, "boom")
      },
      async return() {
        state.returnCalls++
        return { done: true, value: undefined }
      },
    }
    const response = await encodeReply({ ...CONTEXT, stream: true }, iterator)
    expect(response.status).toBe(502)
    expect(state.nextCalls).toBe(1)
    expect(state.returnCalls).toBe(1)
  })

  test("every buffered exit returns the iterator exactly once", async () => {
    const controller = new AbortController()
    const aborted = trackedSteps([
      { kind: "text", delta: "a" },
      () => new Promise((resolve) => setTimeout(() => resolve({ kind: "end", stop: "end_turn" }), 80)),
    ])
    setTimeout(() => controller.abort(), 10)
    const abortedResponse = await encodeReply({ ...CONTEXT, stream: false, signal: controller.signal }, aborted.iterator)
    expect(abortedResponse.status).toBe(499)
    expect(aborted.state.returnCalls).toBe(1)

    for (const [events, expected] of [
      [SCRIPTS.errorAfterStart, 502],
      [SCRIPTS.text, 200],
      [[{ kind: "text", delta: "unfinished" }], 502],
    ]) {
      const tracked = trackedSteps(events)
      const response = await encodeReply({ ...CONTEXT, stream: false }, tracked.iterator)
      expect(response.status).toBe(expected)
      expect(tracked.state.returnCalls).toBe(1)
    }
  })

  test("every stream exit returns the iterator exactly once", async () => {
    for (const [events, expected] of [
      [SCRIPTS.text, 200],
      [SCRIPTS.errorAfterStart, 200],
      [[{ kind: "text", delta: "hi" }, { kind: "mystery" }], 200],
      [[{ kind: "text", delta: "unfinished" }], 200],
    ]) {
      const tracked = trackedSteps(events)
      const response = await encodeReply({ ...CONTEXT, stream: true }, tracked.iterator)
      expect(response.status).toBe(expected)
      await response.text()
      expect(tracked.state.returnCalls).toBe(1)
    }

    const slow = trackedSteps([
      { kind: "text", delta: "before" },
      () => new Promise((resolve) => setTimeout(() => resolve({ kind: "text", delta: "after" }), 100)),
    ])
    const response = await encodeReply({ ...CONTEXT, stream: true }, slow.iterator)
    const reader = response.body.getReader()
    await reader.read()
    await reader.cancel()
    expect(slow.state.returnCalls).toBe(1)
  })
})

describe("live usage conversion", () => {
  test("last prompt window, summed output, and separate cache write", () => {
    const event = usageEventOf([
      { input: 100, read: 20, write: 5, output: 3, thinking: 1 },
      { input: 200, read: 30, write: 7, output: 4, thinking: 2 },
    ])
    expect(event).toEqual({
      kind: "usage",
      input: 200,
      cacheRead: 30,
      cacheWrite: 7,
      output: 7,
      state: "observed",
    })
  })

  test("a call's output is at least its thinking count", () => {
    expect(usageEventOf([{ input: 9, read: 0, write: 0, output: 3, thinking: 10 }])).toEqual({
      kind: "usage",
      input: 9,
      cacheRead: 0,
      cacheWrite: 0,
      output: 10,
      state: "observed",
    })
  })

  test("a thinking-only call is observed output, not unavailable", () => {
    const meta = Buffer.from([0x4a, 0x02, 0x48, 0x32])
    const step = stepUsage(meta)
    expect(step).toEqual({ input: 0, output: 0, write: 0, read: 0, thinking: 50 })
    expect(usageEventOf([step])).toEqual({
      kind: "usage",
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 50,
      state: "observed",
    })
  })

  test("no fresh calls is unavailable, not an observed zero", () => {
    expect(usageEventOf([])).toEqual({
      kind: "usage",
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      state: "unavailable",
    })
    expect(usageEventOf(null).state).toBe("unavailable")
    expect(usageEventOf([{ input: 0, read: 0, write: 0, output: 0, thinking: 0 }]).state).toBe("unavailable")
  })

  test("the existing Chat usage export keeps its shape", () => {
    expect(usageOf([{ input: 100, read: 20, write: 5, output: 3, thinking: 1 }])).toEqual({
      prompt_tokens: 125,
      completion_tokens: 3,
      total_tokens: 128,
      prompt_tokens_details: { cached_tokens: 20 },
      completion_tokens_details: { reasoning_tokens: 1 },
    })
    expect(usageOf([])).toBeNull()
  })
})
