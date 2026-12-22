import { describe, test, expect } from "bun:test"
import {
  prepareNativeTools,
  nativeChoice,
  nativeContentBlocks,
  buildNativeHistory,
  buildNativeRound,
  parseNativeSnapshot,
  NativeConversation,
  NativeSSEReader,
  NativeTurnStream,
  NativeHTTPTransport,
  NativeHTTPError,
  NativeValidationError,
} from "./native_proto.mjs"

const tools = [
  { type: "function", function: { name: "pwsh", description: "Run a shell command", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } },
  { type: "function", function: { name: "read", description: "Read a file", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } } },
]
let uid = 0
const idFactory = () => `00000000-0000-4000-8000-${String(++uid).padStart(12, "0")}`
const textBlock = (text, reasoningContent) => ({ type: "text", text, ...(reasoningContent === undefined ? {} : { reasoningContent }) })
const toolUse = (toolCallId, toolName, toolParams) => ({ type: "tool_use", toolCallId, toolName, toolParams })
const sse = (value, name) => `${name ? `event: ${name}\r\n` : ""}data: ${JSON.stringify(value)}\r\n\r\n`

describe("native tool definitions", () => {
  test("OpenAI functions become toolConfigs and availableTools", () => {
    const got = prepareNativeTools({ tools, tool_choice: "auto" })
    expect(got.choice).toBe("auto")
    expect(got.available).toEqual(["pwsh", "read"])
    expect(got.configs).toEqual(tools.map((t) => ({ name: t.function.name, enable: true, fromClient: true, inputSchema: t.function.parameters, description: t.function.description })))
    expect(prepareNativeTools({ tools: [], tool_choice: "auto" })).toEqual({ configs: [], available: [], choice: "auto" })
  })

  test("invalid or lossy tool declarations are rejected", () => {
    expect(() => prepareNativeTools({ tools: [{ type: "function", function: { name: "bad name" } }] })).toThrow("invalid tool name")
    expect(() => prepareNativeTools({ tools: [{ type: "function", function: { name: "x", strict: true } }] })).toThrow("strict=true")
    expect(() => prepareNativeTools({ tools: [{ type: "function", function: { name: "x" } }, { type: "function", function: { name: "x" } }] })).toThrow("duplicate tool name")
    expect(() => prepareNativeTools({ tools: [{ type: "function", function: { name: "x", description: "d".repeat(8001) } }] })).toThrow("too long")
    expect(nativeChoice(undefined)).toBe("auto")
    expect(nativeChoice("required")).toBe("required")
    expect(nativeChoice({ type: "function", function: { name: "read" } })).toEqual({ type: "function", function: { name: "read" } })
  })

  test("preflight shape rejections are NativeValidationError (a TypeError) so the caller can fall back to text", () => {
    let error
    try { prepareNativeTools({ tools: [{ type: "function", function: { name: "x", strict: true } }] }) } catch (e) { error = e }
    expect(error).toBeInstanceOf(NativeValidationError)
    expect(error).toBeInstanceOf(TypeError)
  })
})

describe("native history and round bodies", () => {
  test("text history maps to native tool_use/tool_result and merges adjacent tool results", () => {
    const messages = [
      { role: "system", content: "You are a careful coding agent." },
      { role: "developer", content: "Keep the answer short." },
      { role: "user", content: "Run echo and read a file." },
      { role: "assistant", content: "", reasoning_content: "Need two tools.", tool_calls: [
        { id: "call_a", type: "function", function: { name: "pwsh", arguments: '{"command":"echo hi"}' } },
        { id: "call_b", type: "function", function: { name: "read", arguments: { file_path: "x.txt" } } },
      ] },
      { role: "tool", tool_call_id: "call_a", content: "hi\n", name: "pwsh" },
      { role: "tool", tool_call_id: "call_b", content: [{ type: "text", text: "file body" }], name: "read" },
      { role: "user", content: "Continue." },
    ]
    const built = buildNativeRound({ conversationId: "conv-1", turnRequestId: "turn-1", messages, tools, toolChoice: "auto", modelType: 77 })
    expect(built.roundBody.toolConfigs).toBeUndefined()
    expect(built.turnBody.toolConfigs.map((c) => c.name)).toEqual(["pwsh", "read"])
    expect(built.turnBody.availableTools).toEqual(["pwsh", "read"])
    expect(built.turnBody.source).toBe("CatX")
    expect(built.turnBody.mode).toBe("CATX_APP")
    expect(built.messages.map((m) => m.type)).toEqual(["user", "assistant", "tool", "user"])
    expect(built.messages.filter((m) => m.type === "tool")).toHaveLength(1)
    expect(built.messages[1].content.filter((b) => b.type === "tool_use").map((b) => [b.toolCallId, b.toolName, b.toolParams])).toEqual([
      ["call_a", "pwsh", '{"command":"echo hi"}'],
      ["call_b", "read", '{"file_path":"x.txt"}'],
    ])
    expect(built.messages[1].content[0].reasoningContent).toBe("Need two tools.")
    expect(built.messages[2].content.map((b) => [b.type, b.toolCallId, b.toolResult])).toEqual([
      ["tool_result", "call_a", "hi\n"],
      ["tool_result", "call_b", "file body"],
    ])
    expect(built.requestContext).toEqual({ system_prompt: "You are a careful coding agent.", rules_message: "Keep the answer short." })
  })

  test("user images map to native imageUrl blocks; unsupported image shapes and non-text tool results are refused", () => {
    expect(nativeContentBlocks([{ type: "image_url", image_url: { url: "https://example.test/a.png", detail: "high" } }], "user")).toEqual([{ type: "image_url", imageUrl: { url: "https://example.test/a.png", detail: "high" } }])
    expect(() => nativeContentBlocks([{ type: "input_image", image_url: "x" }], "user")).toThrow("image_url block shape only")
    expect(() => buildNativeHistory([{ role: "tool", tool_call_id: "c", content: [{ type: "image_url", image_url: "x" }] }])).toThrow("unsupported non-text blocks")
    expect(() => buildNativeHistory([{ role: "assistant", content: [{ type: "image_url", image_url: "x" }] }])).toThrow("native images are accepted only in user messages")
    expect(() => buildNativeHistory([{ role: "user", content: "" }])).toThrow("user message content cannot be empty")
    expect(() => buildNativeHistory([{ role: "user", content: null }])).toThrow("user message content cannot be empty")
    expect(() => buildNativeHistory([{ role: "user", content: "   " }])).toThrow("user message content cannot be empty")
    expect(() => buildNativeHistory([{ role: "user", content: [{ type: "text", text: " \n " }] }])).toThrow("user message content cannot be empty")
  })

  test("conversation turns ending in a tool result are native tool-result tails", () => {
    const built = buildNativeRound({
      conversationId: "c", turnRequestId: "t", tools, toolChoice: "auto", modelType: 77,
      messages: [
        { role: "user", content: "call it" },
        { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' } }] },
        { role: "tool", tool_call_id: "c1", content: "/work", name: "pwsh" },
      ],
    })
    expect(built.turnBody.message.type).toBe("tool")
    expect(built.turnBody.message.content[0]).toEqual({ type: "tool_result", toolCallId: "c1", toolName: "pwsh", toolResult: "/work" })
    expect(built.roundBody.messages).toEqual(built.messages)
  })

  test("the native body budget is enforced before any network send", () => {
    expect(() => buildNativeRound({ conversationId: "c", turnRequestId: "t", messages: [{ role: "user", content: "x".repeat(1_100_000) }], tools, modelType: 77 })).toThrow("body budget")
  })

  test("continuation bodies over 500 KB are refused before any network send", () => {
    const conv = new NativeConversation({ idFactory })
    conv.beginRound({ messages: [{ role: "user", content: "check" }], tools, toolChoice: "auto", modelType: 77 })
    conv.observeSnapshot({ id: "cap-msg", finished: true, content: [toolUse("cap-call", "pwsh", '{"command":"pwd"}')] })
    expect(conv.settleTurn({ doneObserved: true, eofObserved: true }).status).toBe("tool_calls")
    expect(() => conv.continueWithToolResults([{ toolCallId: "cap-call", content: "Z".repeat(600_000) }])).toThrow(NativeValidationError)
    expect(() => conv.continueWithToolResults([{ toolCallId: "cap-call", content: "Z".repeat(600_000) }])).toThrow("native tool continuation exceeds the upstream body budget")
    expect(conv.phase).toBe("awaiting_tools")
  })
})

describe("native snapshots and transaction state", () => {
  test("snapshots are cumulative; partial tool arguments become complete pending calls", () => {
    expect(parseNativeSnapshot({ content: [textBlock("hi", "why"), toolUse("c1", "pwsh", '{"command":"pwd"}')], finished: true })).toEqual({
      text: "hi", reasoning: "why", finished: true,
      calls: [{ id: "c1", type: "function", function: { name: "pwsh", arguments: '{"command":"pwd"}' }, partial: false }],
    })
    expect(() => parseNativeSnapshot({ content: [toolUse("c1", "pwsh", '{"command":"pwd"}'), toolUse("c1", "pwsh", "{}")] })).toThrow("duplicate toolCallId")
    expect(() => parseNativeSnapshot({ content: [{ type: "image", url: "x" }] })).toThrow("unsupported native block type")
    expect(() => parseNativeSnapshot({ content: [toolUse("c1", "pwsh", '{"command":')], finished: true })).toThrow("incomplete toolParams")
  })

  test("new round → tool calls → same-conversation turn with ordered tool results → stop", () => {
    const conv = new NativeConversation({ idFactory })
    const start = conv.beginRound({ messages: [{ role: "user", content: "check both" }], tools, toolChoice: "auto", modelType: 77 })
    expect(start.mode).toBe("new_round")
    expect(start.conversationId).not.toBe(start.turnRequestId)
    expect(conv.phase).toBe("streaming")

    const partial = conv.observeSnapshot({ id: "native-message-1", finished: false, content: [textBlock("", "working"), toolUse("native-call-1", "pwsh", '{"command":"ec')] })
    expect(partial.calls).toHaveLength(1)
    expect(partial.calls[0].partial).toBe(true)
    expect(() => conv.settleTurn({ doneObserved: false, eofObserved: true })).toThrow("missing the protocol DONE")
    expect(conv.phase).toBe("streaming")

    const final = conv.observeSnapshot({ id: "native-message-1", finished: true, content: [textBlock("Checking", "working"), toolUse("native-call-1", "pwsh", '{"command":"echo hi"}'), toolUse("native-call-2", "read", '{"file_path":"a.txt"}')] })
    expect(final.calls.map((c) => c.partial)).toEqual([false, false])
    expect(conv.settleTurn({ doneObserved: true, eofObserved: true })).toMatchObject({ status: "tool_calls", text: "Checking", reasoning: "working" })
    expect(conv.phase).toBe("awaiting_tools")
    expect(() => conv.beginRound({ messages: [{ role: "user", content: "again" }], tools })).toThrow("cannot begin a round in phase awaiting_tools")
    expect(() => conv.continueWithToolResults([{ toolCallId: "native-call-1", content: "hi" }])).toThrow("count does not match")
    const continued = conv.continueWithToolResults([{ toolCallId: "native-call-2", content: "a-file" }, { toolCallId: "native-call-1", content: "hi\n" }])
    expect(continued).toMatchObject({ mode: "tool_continuation", conversationId: start.conversationId })
    expect(continued.turnRequestId).not.toBe(start.turnRequestId)
    expect(continued.roundBody).toBeNull()
    expect(continued.turnBody.action).toBe("turn")
    expect(continued.turnBody.message.type).toBe("tool")
    expect(continued.turnBody.message.content).toEqual([
      { type: "tool_result", toolCallId: "native-call-1", toolName: "pwsh", toolResult: "hi\n" },
      { type: "tool_result", toolCallId: "native-call-2", toolName: "read", toolResult: "a-file" },
    ])
    expect(continued.turnBody.toolConfigs.map((c) => c.name)).toEqual(["pwsh", "read"])
    expect(conv.phase).toBe("streaming")
    conv.observeSnapshot({ id: "native-message-2", finished: true, content: [textBlock("approved", "done")] })
    expect(conv.settleTurn({ doneObserved: true, eofObserved: true })).toMatchObject({ status: "stop", text: "approved", reasoning: "done", revision: 2 })
    expect(conv.phase).toBe("complete")
    const followUp = conv.continueWithUserMessage({ role: "user", content: "next task" })
    expect(followUp).toMatchObject({ mode: "user_continuation", conversationId: start.conversationId })
    expect(followUp.turnRequestId).not.toBe(continued.turnRequestId)
    expect(followUp.roundBody).toBeNull()
    expect(followUp.turnBody.message).toMatchObject({ type: "user", finished: true, content: [{ type: "text", text: "next task" }] })
    expect(followUp.turnBody.toolConfigs.map((c) => c.name)).toEqual(["pwsh", "read"])
    conv.observeSnapshot({ id: "native-message-3", finished: true, content: [textBlock("second answer")] })
    expect(conv.settleTurn({ doneObserved: true, eofObserved: true })).toMatchObject({ status: "stop", text: "second answer", revision: 3 })
    expect(conv.cancel("late cancel")).toBe(false)
    const stopped = new NativeConversation({ idFactory })
    stopped.beginRound({ messages: [{ role: "user", content: "plain answer" }], tools })
    stopped.observeSnapshot({ id: "native-stop-message", finished: true, content: [textBlock("approved", "done")] })
    expect(stopped.settleTurn({ doneObserved: true, eofObserved: true })).toMatchObject({ status: "stop", text: "approved", reasoning: "done", revision: 1 })
    expect(stopped.phase).toBe("complete")
    expect(stopped.cancel("late cancel")).toBe(false)
  })

  test("queued user messages resume with tool results in one delta round on the same conversation", () => {
    const conv = new NativeConversation({ idFactory })
    const start = conv.beginRound({ messages: [{ role: "user", content: "check both" }], tools, toolChoice: "auto", modelType: 77 })
    conv.observeSnapshot({ id: "queue-msg-1", finished: true, content: [toolUse("queue-call-1", "pwsh", '{"command":"pwd"}'), toolUse("queue-call-2", "read", '{"file_path":"a.txt"}')] })
    expect(conv.settleTurn({ doneObserved: true, eofObserved: true })).toMatchObject({ status: "tool_calls" })
    const queued = conv.queuedContinuation({
      results: [
        { toolCallId: "queue-call-2", content: [{ type: "text", text: "file body" }] },
        { toolCallId: "queue-call-1", content: "/work" },
      ],
      userMessages: [
        { role: "user", content: "also inspect it" },
        { role: "user", content: [{ type: "text", text: "then summarize" }] },
      ],
    })
    expect(queued.mode).toBe("queued_continuation")
    expect(queued.conversationId).toBe(start.conversationId)
    expect(queued.roundBody.messages.map((m) => m.type)).toEqual(["tool", "user", "user"])
    expect(queued.roundBody.messages[0].content).toEqual([
      { type: "tool_result", toolCallId: "queue-call-1", toolName: "pwsh", toolResult: "/work" },
      { type: "tool_result", toolCallId: "queue-call-2", toolName: "read", toolResult: "file body" },
    ])
    expect(queued.roundBody.messages.slice(1).map((m) => m.content[0].text)).toEqual(["also inspect it", "then summarize"])
    expect(queued.turnBody.message).toMatchObject({ type: "user", finished: true, content: [{ type: "text", text: "then summarize" }] })
    expect(queued.turnBody.conversationId).toBe(start.conversationId)
    expect(queued.turnBody.toolConfigs.map((c) => c.name)).toEqual(["pwsh", "read"])
    expect(conv.phase).toBe("streaming")
  })

  test("regressing a tool call and cancelling a live turn fail closed", () => {
    const conv = new NativeConversation({ idFactory })
    conv.beginRound({ messages: [{ role: "user", content: "x" }], tools })
    conv.observeSnapshot({ id: "m", finished: false, content: [toolUse("c1", "pwsh", '{"command":"a"}')] })
    expect(() => conv.observeSnapshot({ id: "m", finished: true, content: [textBlock("never mind")] })).toThrow("tool call list regressed")
    expect(() => conv.observeSnapshot({ id: "m2", finished: true, content: [] })).toThrow("message identity changed")
    const live = new NativeConversation({ idFactory })
    live.beginRound({ messages: [{ role: "user", content: "cancel" }], tools })
    expect(live.cancel("stop button")).toBe(true)
    expect(live.phase).toBe("cancelled")
    expect(() => live.observeSnapshot({ id: "late", finished: true, content: [textBlock("late")] })).toThrow("cannot observe a snapshot")
  })

  test("buffered callers cannot settle a snapshot whose assistant text or reasoning regressed", () => {
    const textConv = new NativeConversation({ idFactory })
    textConv.beginRound({ messages: [{ role: "user", content: "x" }], tools })
    textConv.observeSnapshot({ id: "m", finished: false, content: [textBlock("FULL TEXT", "long thought")] })
    expect(() => textConv.observeSnapshot({ id: "m", finished: true, content: [textBlock("FULL", "long thought")] })).toThrow("assistant text regressed")
    // The rejected final snapshot was never accepted; the last valid snapshot
    // is still unfinished, so this turn cannot settle as a success.
    expect(() => textConv.settleTurn({ doneObserved: true, eofObserved: true })).toThrow("not finished")
    const reasoningConv = new NativeConversation({ idFactory })
    reasoningConv.beginRound({ messages: [{ role: "user", content: "x" }], tools })
    reasoningConv.observeSnapshot({ id: "m", finished: false, content: [textBlock("ok", "long thought")] })
    expect(() => reasoningConv.observeSnapshot({ id: "m", finished: true, content: [textBlock("ok", "short")] })).toThrow("reasoning regressed")
  })
})

describe("native SSE and incremental streaming", () => {
  test("split chunks, comments, cumulative snapshots and usage settle a tool turn", () => {
    const conv = new NativeConversation({ idFactory })
    conv.beginRound({ messages: [{ role: "user", content: "native sse" }], tools, toolChoice: "auto", modelType: 77 })
    const seen = []
    const stream = new NativeTurnStream(conv, (snap) => seen.push(snap))
    const partial = { id: "native-sse-1", finished: false, content: [textBlock("Checking", "thinking"), toolUse("call_s1", "pwsh", '{"command":"ls')] }
    const final = { id: "native-sse-1", finished: true, content: [textBlock("Checking now", "thinking done"), toolUse("call_s1", "pwsh", '{"command":"ls -l"}'), toolUse("call_s2", "read", '{"file_path":"f.txt"}')] }
    const wire = ": keepalive\r\n\r\n" + sse({ data: { message: partial } }) + sse({ data: { usage: { prompt_tokens: 100, completion_tokens: 23, total_tokens: 123 } } }) + sse({ data: { message: final, contextInfo: { usage: { promptTokens: 100, completionTokens: 23, totalTokens: 123 }, contextWindowTokens: 204800, maxOutputTokens: 32768, maxTokens: 184800, compactThresholdTokens: 171800, totalUsageTokens: 19650, compactRatio: 0.9296536796536796 } } }) + "data: [DONE]\r\n\r\n"
    for (let i = 0; i < wire.length; i += 7) stream.push(wire.slice(i, i + 7))
    expect(stream.finish()).toMatchObject({ status: "tool_calls", revision: 1 })
    expect(seen).toHaveLength(2)
    expect(seen.map((s) => s.text)).toEqual(["Checking", "Checking now"])
    expect(stream.snapshotCount).toBe(2)
    expect("snapshots" in stream).toBe(false)
    expect(stream.usage).toEqual({ prompt_tokens: 100, completion_tokens: 23, total_tokens: 123 })
    expect(stream.contextInfo).toEqual({ contextWindowTokens: 204800, maxOutputTokens: 32768, maxTokens: 184800, compactThresholdTokens: 171800, totalUsageTokens: 19650, compactRatio: 0.9296536796536796 })
    expect(conv.phase).toBe("awaiting_tools")
    expect(conv.cancel("request done")).toBe(true)
  })

  test("missing DONE, unframed events and upstream errors are rejected, never treated as success", () => {
    const fresh = () => { const c = new NativeConversation({ idFactory }); c.beginRound({ messages: [{ role: "user", content: "x" }], tools }); return c }
    const noDone = fresh()
    const s1 = new NativeTurnStream(noDone)
    s1.push(sse({ message: { id: "m", finished: true, content: [textBlock("late")] } }))
    expect(() => s1.finish()).toThrow("missing the protocol DONE")
    expect(noDone.phase).toBe("streaming")

    const badName = fresh()
    const s2 = new NativeTurnStream(badName)
    expect(() => s2.push(sse({ hello: 1 }, "ping"))).toThrow("unsupported native SSE event name")

    const brokenJSON = fresh()
    const s3 = new NativeTurnStream(brokenJSON)
    expect(() => s3.push('data: {"hello"\n\n')).toThrow("not complete JSON")

    const business = fresh()
    const s4 = new NativeTurnStream(business)
    expect(() => s4.push('data: {"code":500,"msg":"vendor down"}\n\n')).toThrow("business error code=500")

    const reader = new NativeSSEReader()
    expect(() => reader.push("no-such-field: x\n\n", () => {})).toThrow("unknown field")
  })
})

describe("native HTTP transport", () => {
  const makeMock = () => {
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      const path = new URL(url).pathname
      const body = init.body ? JSON.parse(init.body) : null
      calls.push({ path, body, headers: init.headers })
      if (path === "/api/agent/conversation/round") return new Response(JSON.stringify({ code: 0, data: { accepted: true } }), { status: 200, headers: { "content-type": "application/json" } })
      if (path === "/api/agent/conversation/event") return new Response(JSON.stringify({ code: 0 }), { status: 200, headers: { "content-type": "application/json" } })
      if (path === "/api/agent/conversation/turn") {
        const wire = body.message.type === "tool" || body.message.content?.[0]?.text === "second task"
          ? sse({ message: { id: "mock-2", finished: true, content: [textBlock("approved:MOCK_OK", "done")] }, usage: { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37 } }) + "data: [DONE]\n\n"
          : sse({ data: { message: { id: "mock-1", finished: true, content: [textBlock("", "native"), toolUse("mock-call-1", "pwsh", '{"command":"echo NATIVE_MOCK"}')] } }, usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }) + "data: [DONE]\r\n\r\n"
        return new Response(wire, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      return new Response("not found", { status: 404 })
    }
    return { calls, fetchImpl }
  }

  test("openRound awaits round → event → accepted turn BEFORE readTurn consumes any SSE", async () => {
    const mock = makeMock()
    const state = new NativeConversation({ idFactory })
    const transport = new NativeHTTPTransport({ origin: "https://mock.catpaw.local", headers: { Authorization: "Bearer REDACTED-BUT-PASSED", "content-type": "text/plain" }, fetchImpl: mock.fetchImpl })
    const opened = await transport.openRound(state, { messages: [{ role: "system", content: "be exact" }, { role: "user", content: "call pwsh" }], tools, toolChoice: "required", modelType: 77 })
    expect(opened).toBeInstanceOf(Response)
    expect(opened.status).toBe(200)
    expect(state.phase).toBe("streaming")
    expect(state.lastTurn).toBeNull() // headers accepted, body deliberately not consumed yet
    expect(mock.calls.map((c) => c.path)).toEqual(["/api/agent/conversation/round", "/api/agent/conversation/event", "/api/agent/conversation/turn"])
    expect(mock.calls[0].body.toolConfigs).toBeUndefined()
    expect(mock.calls[0].body.toolChoice).toBeUndefined()
    expect(mock.calls[2].body.toolConfigs).toHaveLength(2)
    expect(mock.calls[2].body.availableTools).toEqual(["pwsh", "read"])
    expect(mock.calls[2].body.message.type).toBe("user")
    expect(mock.calls[2].headers.Authorization).toBe("Bearer REDACTED-BUT-PASSED")
    expect(mock.calls[2].headers["content-type"]).toBe("application/json")
    expect(mock.calls[2].headers.enableheartbeat).toBe("true")
    expect(mock.calls.map((c) => c.headers["m-spanid"])).toEqual(["0.2", "0.3", "0.4.1"])
    expect(mock.calls.map((c) => c.headers["m-spanname"])).toEqual(["conversation.round", "conversation.event", "conversation.turn"])

    const r1 = await transport.readTurn(opened, state)
    expect(r1).toMatchObject({ status: "tool_calls", usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } })
    expect(r1.calls.map((c) => c.function.name)).toEqual(["pwsh"])
    expect(state.phase).toBe("awaiting_tools")
    expect(mock.calls).toHaveLength(3) // readTurn added no HTTP request
  })

  test("tool results continue the SAME conversation with only one /turn and no replayed history", async () => {
    const mock = makeMock()
    const transport = new NativeHTTPTransport({ origin: "https://mock.catpaw.local", headers: {}, fetchImpl: mock.fetchImpl })
    const first = new NativeConversation({ idFactory })
    const opened = await transport.openRound(first, { messages: [{ role: "user", content: "get pwd" }], tools, modelType: 77 })
    const r1 = await transport.readTurn(opened, first)
    expect(r1.calls[0].id).toBe("mock-call-1")

    expect(typeof transport.continueWithToolResults).toBe("function")
    expect(typeof first.continueWithToolResults).toBe("function")
    const res2 = await transport.continueWithToolResults(first, [{ toolCallId: "mock-call-1", content: "NATIVE_MOCK\n" }])
    expect(res2.status).toBe(200)
    const r2 = await transport.readTurn(res2, first)
    expect(r2).toMatchObject({ status: "stop", text: "approved:MOCK_OK", usage: { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37 } })
    expect(first.phase).toBe("complete")
    expect(mock.calls.map((c) => c.path)).toEqual([
      "/api/agent/conversation/round", "/api/agent/conversation/event", "/api/agent/conversation/turn",
      "/api/agent/conversation/turn",
    ])
    const nextTurn = mock.calls[3].body
    expect(nextTurn.conversationId).toBe(mock.calls[0].body.conversationId)
    expect(nextTurn.turnRequestId).not.toBe(mock.calls[2].body.turnRequestId)
    expect(nextTurn.message.type).toBe("tool")
    expect(nextTurn.message.content).toEqual([{ type: "tool_result", toolCallId: "mock-call-1", toolName: "pwsh", toolResult: "NATIVE_MOCK\n" }])
    expect(nextTurn.toolConfigs.map((c) => c.name)).toEqual(["pwsh", "read"])
    expect(nextTurn.messages).toBeUndefined()

    const nextRes = await transport.continueWithUserMessage(first, { role: "user", content: "second task" })
    const r3 = await transport.readTurn(nextRes, first)
    expect(r3).toMatchObject({ status: "stop", text: "approved:MOCK_OK" })
    expect(first.phase).toBe("complete")
    expect(mock.calls.map((c) => c.path)).toEqual([
      "/api/agent/conversation/round", "/api/agent/conversation/event", "/api/agent/conversation/turn",
      "/api/agent/conversation/turn", "/api/agent/conversation/turn",
    ])
    const followTurn = mock.calls[4].body
    expect(followTurn.conversationId).toBe(mock.calls[0].body.conversationId)
    expect(followTurn.turnRequestId).not.toBe(nextTurn.turnRequestId)
    expect(followTurn.message.type).toBe("user")
    expect(followTurn.message.content).toEqual([{ type: "text", text: "second task" }])
    expect(followTurn.messages).toBeUndefined()
  })

  test("HTTP refusals keep structured step/status/body; business and turn errors are classifiable", async () => {
    const request = { messages: [{ role: "user", content: "hi" }], tools, modelType: 77 }
    const capture = async (fetchImpl) => { try { await new NativeHTTPTransport({ origin: "https://mock.catpaw.local", headers: {}, fetchImpl }).beginRound(new NativeConversation({ idFactory }), request) } catch (e) { return e } return null }
    for (const status of [401, 402, 429, 504]) {
      const error = await capture(async (url) => String(url).endsWith("/round") ? new Response(`round refused ${status}`, { status, headers: { "retry-after": "17" } }) : new Response("unexpected", { status: 500 }))
      expect(error).toBeInstanceOf(NativeHTTPError)
      expect(error).toMatchObject({ step: "round", status, body: `round refused ${status}` })
      expect(error.upstreamHeaders.get("retry-after")).toBe("17")
    }
    const business = await capture(async () => new Response(JSON.stringify({ code: 4010, msg: "token expired" }), { status: 200, headers: { "content-type": "application/json" } }))
    expect(business).toBeInstanceOf(NativeHTTPError)
    expect(business).toMatchObject({ step: "round", status: null, code: 4010, said: "token expired" })
    let turnCalls = 0
    const turnError = await capture(async (url) => {
      turnCalls += 1
      const path = new URL(url).pathname
      if (path.endsWith("/round")) return new Response(JSON.stringify({ code: 0 }), { status: 200 })
      if (path.endsWith("/event")) return new Response(JSON.stringify({ code: 0 }), { status: 200 })
      return new Response("too many conversations", { status: 429, headers: { "retry-after": "17" } })
    })
    expect(turnError).toBeInstanceOf(NativeHTTPError)
    expect(turnError).toMatchObject({ step: "turn", status: 429, body: "too many conversations" })
    expect(turnError.upstreamHeaders.get("retry-after")).toBe("17")
    expect(turnCalls).toBe(3) // round + event + the refused turn
  })
})
