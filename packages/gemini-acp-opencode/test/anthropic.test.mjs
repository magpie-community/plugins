import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  BridgeError,
  anthropicErrorType,
  blockToAcpParts,
  closestEffort,
  contentBlocksOf,
  estimateInputTokens,
  extractDocumentText,
  extractInstructions,
  formatConversationReplay,
  jsonError,
  jsonResponseFromStream,
  makeAnthropicSseController,
  messageDigest,
  normalizeToolCatalog,
  requestedEffort,
  sanitizeInputSchema,
  toolResultText,
  toolResultToMcpContent,
  trailingMessages,
  validateBody,
} from "../lib/anthropic.mjs"

describe("lib/anthropic.mjs", () => {
  it("preserves response metadata after partial output in non-streaming mode", async () => {
    const stream = makeAnthropicSseController({ mode: "json" })
    stream.pushText("already started")
    stream.fail("expired", "authentication_error", new BridgeError(401, "expired", "auth_expired", {
      retryAfter: 12, headers: { "X-Magpie-Sign-In": "expired" }, noRetry: true,
    }))
    const response = await stream.toJsonResponse()
    assert.equal(response.status, 401)
    assert.equal(response.headers.get("retry-after"), "12")
    assert.equal(response.headers.get("x-magpie-sign-in"), "expired")
    assert.equal(response.headers.get("x-magpie-no-retry"), "true")
    assert.equal((await response.json()).error.code, "auth_expired")
  })

  it("validates request bodies and maps status codes to Anthropic error types", async () => {
    assert.throws(() => validateBody(null), err => err instanceof BridgeError && err.statusCode === 400)
    assert.throws(() => validateBody([]), err => err instanceof BridgeError && err.statusCode === 400)
    assert.throws(() => validateBody({ messages: [] }), err => err instanceof BridgeError && err.statusCode === 400)
    assert.doesNotThrow(() => validateBody({ messages: [{ role: "user", content: "hi" }] }))

    assert.equal(anthropicErrorType(400), "invalid_request_error")
    assert.equal(anthropicErrorType(401), "authentication_error")
    assert.equal(anthropicErrorType(403), "permission_error")
    assert.equal(anthropicErrorType(404), "not_found_error")
    assert.equal(anthropicErrorType(429), "rate_limit_error")
    assert.equal(anthropicErrorType(503), "overloaded_error")
    assert.equal(anthropicErrorType(529), "overloaded_error")
    assert.equal(anthropicErrorType(502), "api_error")

    const resp = jsonError(400, "bad input", "bad_input", {
      noRetry: true,
      retryAfter: 5,
      headers: { "X-Custom": "1" },
    })
    assert.equal(resp.status, 400)
    assert.equal(resp.headers.get("X-Magpie-No-Retry"), "true")
    assert.equal(resp.headers.get("Retry-After"), "5")
    assert.equal(resp.headers.get("X-Custom"), "1")
    const payload = await resp.json()
    assert.equal(payload.error.type, "invalid_request_error")
    assert.equal(payload.error.code, "bad_input")
  })

  it("extracts system instructions and estimates input tokens including multimodal blocks", () => {
    assert.equal(extractInstructions({}), "")
    assert.equal(extractInstructions({ system: "  Be concise. " }), "Be concise.")
    assert.equal(
      extractInstructions({
        system: [
          { type: "text", text: "Rule 1" },
          { type: "ignored", text: "skip" },
          { type: "text", text: "Rule 2" },
        ],
      }),
      "Rule 1\n\nRule 2",
    )

    const tokens = estimateInputTokens({
      system: "System prompt",
      tools: [{ name: "Read", input_schema: { type: "object", properties: {} } }],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect this screenshot" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
          ],
        },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Analyzing image" },
            { type: "tool_use", id: "t1", name: "Read", input: { file: "a.png" } },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [
                { type: "text", text: "Captured" },
                { type: "image", source: { type: "base64", media_type: "image/png", data: "BBBB".repeat(5000) } },
              ],
            },
          ],
        },
      ],
    })
    // 2 images * 1024 + text tokens, without counting raw base64 chars as text
    assert.ok(tokens >= 2048 && tokens < 2600, `unexpected token estimate: ${tokens}`)
  })

  it("resolves requestedEffort and closestEffort accurately across all budget and header tiers", () => {
    assert.equal(closestEffort([], "high"), null)
    assert.equal(closestEffort(["low", "medium", "high"], ""), null)
    assert.equal(closestEffort(["low", "medium", "high"], "unknown"), null)
    assert.equal(closestEffort(["low", "medium", "high"], "xhigh"), "high")
    assert.equal(closestEffort(["low", "medium", "high"], "max"), "high")
    assert.equal(closestEffort(["low", "medium", "high"], "minimal"), "low")
    assert.equal(closestEffort(["low", "medium", "high"], "medium"), "medium")

    assert.deepEqual(requestedEffort({ thinking: { type: "disabled" } }, "high", "xhigh"), {
      thinkingEnabled: false,
      effort: null,
    })
    assert.deepEqual(requestedEffort({ thinking: { budget_tokens: 0 } }, "high", ""), {
      thinkingEnabled: false,
      effort: null,
    })
    assert.deepEqual(requestedEffort({}, "none", ""), {
      thinkingEnabled: false,
      effort: null,
    })
    assert.deepEqual(requestedEffort({}, "off", ""), {
      thinkingEnabled: false,
      effort: null,
    })
    assert.deepEqual(requestedEffort({ output_config: { effort: "max" } }, "", ""), {
      thinkingEnabled: true,
      effort: "xhigh",
    })
    assert.deepEqual(requestedEffort({ reasoning_effort: "low" }, "", ""), {
      thinkingEnabled: true,
      effort: "low",
    })
    assert.deepEqual(requestedEffort({}, "medium", "xhigh"), {
      thinkingEnabled: true,
      effort: "xhigh",
    })
    assert.deepEqual(requestedEffort({ thinking: { budget_tokens: 1024 } }), {
      thinkingEnabled: true,
      effort: "minimal",
    })
    assert.deepEqual(requestedEffort({ thinking: { budget_tokens: 4000 } }), {
      thinkingEnabled: true,
      effort: "low",
    })
    assert.deepEqual(requestedEffort({ thinking: { budget_tokens: 10000 } }), {
      thinkingEnabled: true,
      effort: "medium",
    })
    assert.deepEqual(requestedEffort({ thinking: { budget_tokens: 20000 } }), {
      thinkingEnabled: true,
      effort: "high",
    })
    assert.deepEqual(requestedEffort({ thinking: { budget_tokens: 32000 } }), {
      thinkingEnabled: true,
      effort: "xhigh",
    })
    assert.deepEqual(requestedEffort({}), {
      thinkingEnabled: true,
      effort: null,
    })
  })

  it("sanitizes complex JSON schemas ($ref, multi-hop $ref, cyclic $ref, RFC-6901 pointers, const, tuple items, deep nesting)", () => {
    // Build a >50 level deep schema to exercise MAX_SCHEMA_DEPTH guard
    let deepSchema = { type: "string" }
    for (let i = 0; i < 55; i++) {
      deepSchema = { type: "object", properties: { child: deepSchema } }
    }

    const complex = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $defs: {
        Tag: {
          type: "string",
          minLength: 1,
        },
        Hop1: { $ref: "#/$defs/Hop2" },
        Hop2: { $ref: "#/$defs/Tag", description: "Overridden description" },
        CycleA: { $ref: "#/$defs/CycleB" },
        CycleB: { $ref: "#/$defs/CycleA" },
        ForbidExtra: false,
        AllowAny: true,
        "a/b~c": {
          "prop name": { type: "boolean" },
        },
        Node: {
          type: "object",
          properties: {
            label: { $ref: "#/$defs/Tag" },
            children: {
              type: "array",
              items: { $ref: "#/$defs/Node" },
            },
          },
          required: ["label", "nonExistentProp"],
        },
      },
      properties: {
        mode: { const: "strict" },
        version: { const: 2 },
        ratio: { const: 1.5 },
        flag: { const: true },
        multiHop: { $ref: "#/$defs/Hop1" },
        mutualCycle: { $ref: "#/$defs/CycleA" },
        escapedPtr: { $ref: "#/$defs/a~1b~0c/prop%20name" },
        boolRefFalse: { $ref: "#/$defs/ForbidExtra" },
        boolRefTrue: { $ref: "#/$defs/AllowAny" },
        danglingRef: { $ref: "#/$defs/DoesNotExist" },
        nullableUnion: { type: ["null", "string"] },
        onlyNullType: { type: ["null"] },
        tupleField: {
          type: "array",
          items: [{ type: "string" }, { type: "number" }],
        },
        bareArray: {
          type: "array",
          items: { description: "Arbitrary list items" },
        },
        missingItemsArray: {
          type: "array",
        },
        combinators: {
          anyOf: [{ type: "string" }, { const: 7 }],
          additionalProperties: false,
        },
        deep: deepSchema,
        rootNode: { $ref: "#/$defs/Node" },
      },
      required: ["mode", "missingKey", "mode"],
    }

    const clean = sanitizeInputSchema(complex)
    assert.equal(clean.type, "object")
    assert.equal(clean.$defs, undefined)
    assert.equal(clean.$schema, undefined)
    assert.deepEqual(clean.required, ["mode"])

    // `const` lowered to `enum` + inferred primitive type
    assert.deepEqual(clean.properties.mode, { type: "string", enum: ["strict"] })
    assert.deepEqual(clean.properties.version, { type: "integer", description: "Must equal: 2" })
    assert.deepEqual(clean.properties.ratio, { type: "number", description: "Must equal: 1.5" })
    assert.deepEqual(clean.properties.flag, { type: "boolean", description: "Must equal: true" })

    // Multi-hop `$ref`, mutual `$ref` cycle, RFC-6901 escaped pointer, boolean `$ref`, dangling `$ref`
    assert.deepEqual(clean.properties.multiHop, {
      type: "string",
      minLength: 1,
      description: "Overridden description",
    })
    assert.match(clean.properties.mutualCycle.description, /Recursive schema/)
    assert.deepEqual(clean.properties.escapedPtr, { type: "boolean" })
    assert.match(clean.properties.boolRefFalse.description, /No value/i)
    assert.match(clean.properties.boolRefTrue.description, /any (?:JSON )?value/i)
    assert.match(clean.properties.danglingRef.description, /Unresolved schema reference/)

    // Type array unions lowered cleanly
    assert.deepEqual(clean.properties.nullableUnion.type, ["string", "null"])
    assert.equal(clean.properties.onlyNullType.type, "null")

    // Tuple `items` converted to `anyOf`
    assert.deepEqual(clean.properties.tupleField.items, {
      anyOf: [{ type: "string" }, { type: "number" }],
    })

    // Gemini arrays always have items; untyped items remain permissive.
    assert.equal(clean.properties.bareArray.items.description, "Arbitrary list items")
    assert.deepEqual(clean.properties.bareArray.items.anyOf, clean.properties.missingItemsArray.items.anyOf)
    assert.ok(clean.properties.bareArray.items.anyOf.some((item) => item.type === "array"))

    // Combinators & boolean additionalProperties preserved
    assert.equal(clean.properties.combinators.additionalProperties, false)
    assert.deepEqual(clean.properties.combinators.anyOf[1], { type: "integer", description: "Must equal: 7" })

    // Recursive self-reference & depth > 48 do not stack overflow
    assert.deepEqual(clean.properties.rootNode.properties.label, { type: "string", minLength: 1 })
    assert.deepEqual(clean.properties.rootNode.required, ["label"])
    assert.equal(clean.properties.deep.type, "object")

    // Root fallback for non-object schemas
    assert.deepEqual(sanitizeInputSchema(null), { type: "object", properties: {} })
    assert.deepEqual(sanitizeInputSchema(true), { type: "object", properties: {} })
  })

  it("normalizes diverse tool catalog descriptor shapes (input_schema, inputSchema, parameters, custom)", () => {
    assert.deepEqual(normalizeToolCatalog(null), [])
    const catalog = normalizeToolCatalog([
      null,
      { description: "missing name" },
      { type: "web_search_20250305", name: "web_search" },
      { name: "web_search", description: "duplicate" },
      { name: "mcp_style", description: "MCP camelCase", inputSchema: { type: "object", properties: { a: { type: "string" } } } },
      { name: "openai_style", description: "Parameters field", parameters: { type: "object", properties: { b: { type: "integer" } } } },
      {
        name: "custom_wrapped",
        custom: {
          description: "Nested custom tool",
          input_schema: { type: "object", properties: { c: { const: "fixed" } }, required: ["c"] },
        },
      },
      { name: "ping", input_schema: null },
    ])

    assert.deepEqual(catalog.map(t => t.name), [
      "web_search",
      "mcp_style",
      "openai_style",
      "custom_wrapped",
      "ping",
    ])
    assert.deepEqual(catalog[0].inputSchema.required, ["query"])
    assert.equal(catalog[1].inputSchema.properties.a.type, "string")
    assert.equal(catalog[2].inputSchema.properties.b.type, "integer")
    assert.equal(catalog[3].description, "Nested custom tool")
    assert.deepEqual(catalog[3].inputSchema.properties.c, { type: "string", enum: ["fixed"] })
    assert.deepEqual(catalog[4].inputSchema, { type: "object", properties: {} })
  })

  it("computes stable messageDigest regardless of thinking / redacted_thinking blocks", () => {
    const withoutThinking = {
      role: "assistant",
      content: [
        { type: "text", text: "Let me check that file." },
        { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "/a.txt" } },
      ],
    }
    const withThinking = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "I should read /a.txt first", signature: "oc_123" },
        { type: "redacted_thinking", data: "opaque" },
        { type: "text", text: "" },
        { type: "text", text: "Let me check that file." },
        { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "/a.txt" } },
      ],
    }
    assert.equal(messageDigest(withoutThinking), messageDigest(withThinking))
  })

  it("converts multimodal tool_result, documents, and extra user blocks into MCP content without base64 text bloat", () => {
    const toolBlock = {
      type: "tool_result",
      tool_use_id: "toolu_img",
      content: [
        { type: "text", text: "Screenshot captured" },
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUg==" },
        },
        {
          type: "document",
          title: "notes.txt",
          source: { type: "base64", media_type: "text/plain", data: Buffer.from("hello doc").toString("base64") },
        },
      ],
    }
    const extraBlocks = [
      { type: "text", text: "<system-reminder>Stay concise</system-reminder>" },
    ]

    const summary = toolResultText(toolBlock)
    assert.ok(summary.includes("Screenshot captured"))
    assert.ok(summary.includes("[Image: image/png]"))
    assert.ok(!summary.includes("iVBORw0KGgo"), "toolResultText must not inline base64 image bytes")
    assert.ok(summary.includes("hello doc"))

    assert.equal(toolResultText({ type: "tool_result", content: "plain string result" }), "plain string result")
    assert.deepEqual(toolResultToMcpContent({ type: "tool_result", content: "" }), [{ type: "text", text: "" }])

    const mcpParts = toolResultToMcpContent(toolBlock, extraBlocks)
    assert.deepEqual(mcpParts, [
      { type: "text", text: "Screenshot captured" },
      { type: "image", data: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" },
      { type: "text", text: "[document: notes.txt]\nhello doc\n[end of document]" },
      { type: "text", text: "<system-reminder>Stay concise</system-reminder>" },
    ])

    // Additional document variants: nested content array, binary PDF base64, URL document
    assert.equal(
      extractDocumentText({
        type: "document",
        title: "nested.md",
        source: { type: "content", content: [{ type: "text", text: "Part A" }, { type: "text", text: "Part B" }] },
      }),
      "[document: nested.md]\nPart A\nPart B\n[end of document]",
    )
    assert.equal(
      extractDocumentText({
        type: "document",
        title: "manual.pdf",
        source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQK" },
      }),
      null,
    )
    assert.equal(
      extractDocumentText({
        type: "document",
        source: { type: "url", url: "https://example.com/spec.pdf" },
      }),
      "[document at https://example.com/spec.pdf; its content is not attached here. Fetch the URL with a tool to read it.]",
    )
  })

  it("formats conversation replay including single-turn, multi-turn tool history, and assistant prefill", () => {
    assert.equal(extractDocumentText({
      type: "document",
      title: "readme.md",
      source: { type: "text", data: "# Title" },
    }), "[document: readme.md]\n# Title\n[end of document]")

    assert.deepEqual(contentBlocksOf(null), [])
    assert.deepEqual(contentBlocksOf("hi"), [{ type: "text", text: "hi" }])

    const jpeg = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooA//2Q=="
    const parts = blockToAcpParts(contentBlocksOf([
      { type: "text", text: "Hello" },
      { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpeg } },
    ]))
    assert.deepEqual(parts, [
      { type: "text", text: "Hello" },
      { type: "text", text: "[Image URL: https://example.com/a.png]" },
      { type: "image", data: jpeg, mimeType: "image/jpeg" },
    ])

    // Single user turn needs no [Conversation History] wrapper
    const singleReplay = formatConversationReplay([{ role: "user", content: "Direct prompt" }])
    assert.deepEqual(singleReplay, [{ type: "text", text: "Direct prompt" }])
    assert.deepEqual(formatConversationReplay([]), [{ type: "text", text: "" }])

    // Multi-turn replay with tool_use, error tool_result, and assistant prefill
    const prefillReplay = formatConversationReplay([
      { role: "user", content: "Check config and return JSON" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Need config.json" },
          { type: "text", text: "Reading config." },
          { type: "tool_use", id: "t1", name: "Read", input: { path: "config.json" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", is_error: true, content: "ENOENT" },
        ],
      },
      { role: "assistant", content: "{" },
    ])
    assert.equal(prefillReplay.length, 2)
    assert.ok(prefillReplay[0].text.includes("[Conversation History]"))
    assert.ok(prefillReplay[0].text.includes("[Called tool Read (t1):"))
    assert.ok(prefillReplay[0].text.includes("ENOENT"))
    assert.ok(prefillReplay[1].text.includes("Continue the assistant response directly"))
    assert.ok(prefillReplay[1].text.includes("{"))

    const trailing = trailingMessages([
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "ok" },
          { type: "text", text: "reminder" },
        ],
      },
    ])
    assert.equal(trailing.isUserLast, true)
    assert.equal(trailing.history.length, 2)
    assert.equal(trailing.toolResults.length, 1)
    assert.equal(trailing.nonToolBlocks.length, 1)
    assert.equal(trailingMessages([]).isUserLast, false)
  })

  it("streams SSE blocks, handles reader cancellation idempotently, and maps all error types in jsonResponseFromStream", async () => {
    let firstFired = 0
    const sse = makeAnthropicSseController({
      model: "google-ai-plan/gemini-4-neon",
      inputTokens: 42,
      onFirstEvent: () => { firstFired++ },
    })
    sse.pushThinking("") // empty ignored
    sse.pushText("") // empty ignored
    assert.equal(sse.isStarted(), false)

    sse.pushThinking("Step 1. ")
    sse.pushThinking("Step 2.")
    sse.pushText("Calling tool...")
    sse.pushToolUse({ id: "toolu_abc", name: "Read", input: { path: "foo.js" } })
    sse.finish({
      usage: { inputTokens: 50, outputTokens: 25, cachedReadTokens: 10 },
    })
    // Subsequent calls after close are safe no-ops
    sse.pushText("ignored")
    sse.finish()
    sse.fail("ignored")

    assert.equal(firstFired, 1)
    assert.equal(sse.isStarted(), true)
    assert.equal(sse.isClosed(), true)

    const jsonResp = await jsonResponseFromStream(new Response(sse.stream), "fallback")
    assert.equal(jsonResp.status, 200)
    const msg = await jsonResp.json()
    assert.equal(msg.model, "google-ai-plan/gemini-4-neon")
    assert.equal(msg.stop_reason, "tool_use")
    assert.equal(msg.usage.input_tokens, 50)
    assert.equal(msg.usage.output_tokens, 25)
    assert.equal(msg.usage.cache_read_input_tokens, 10)
    assert.equal(msg.content.length, 3)
    assert.equal(msg.content[0].type, "thinking")
    assert.equal(msg.content[0].thinking, "Step 1. Step 2.")
    assert.ok(msg.content[0].signature.startsWith("oc_"))
    assert.deepEqual(msg.content[1], { type: "text", text: "Calling tool..." })
    assert.deepEqual(msg.content[2], {
      type: "tool_use",
      id: "toolu_abc",
      name: "Read",
      input: { path: "foo.js" },
    })

    // Reader cancellation triggers onCancel callback and closes controller
    let cancelCount = 0
    const cancelSse = makeAnthropicSseController({
      model: "gemini-4-neon",
      inputTokens: 10,
      onCancel: () => { cancelCount++ },
    })
    cancelSse.pushText("hello")
    await cancelSse.stream.cancel()
    assert.equal(cancelCount, 1)
    assert.equal(cancelSse.isClosed(), true)

    // Mid-stream errors map back to all corresponding HTTP status codes in jsonResponseFromStream
    const errorMappings = [
      ["authentication_error", 401],
      ["permission_error", 403],
      ["not_found_error", 404],
      ["invalid_request_error", 400],
      ["rate_limit_error", 429],
      ["overloaded_error", 503],
      ["api_error", 502],
    ]
    for (const [errType, expectedStatus] of errorMappings) {
      const errSse = makeAnthropicSseController({ model: "gemini-4-neon", inputTokens: 5 })
      errSse.pushText("partial")
      errSse.fail(`failed with ${errType}`, errType)
      const errResp = await jsonResponseFromStream(new Response(errSse.stream), "gemini-4-neon")
      assert.equal(errResp.status, expectedStatus)
      const errBody = await errResp.json()
      assert.equal(errBody.error.type, errType)
    }
  })

  it("accumulates responses directly in json mode with full parity to jsonResponseFromStream", async () => {
    let firstFired = 0
    const ctrl = makeAnthropicSseController({
      model: "google-ai-plan/gemini-4-neon",
      inputTokens: 42,
      mode: "json",
      onFirstEvent: () => { firstFired++ },
    })
    assert.equal(ctrl.stream, null, "json mode must not allocate a ReadableStream")
    assert.equal(typeof ctrl.toJsonResponse, "function")

    ctrl.pushThinking("Thinking 1. ")
    ctrl.pushThinking("Thinking 2.")
    ctrl.pushText("Answer text")
    ctrl.pushToolUse({ id: "toolu_json_1", name: "Read", input: { path: "a.js" } })
    ctrl.finish({
      usage: { inputTokens: 60, outputTokens: 30, cachedReadTokens: 12, cachedWriteTokens: 4 },
    })

    assert.equal(firstFired, 1)
    assert.equal(ctrl.isStarted(), true)
    assert.equal(ctrl.isClosed(), true)

    const resp = await ctrl.toJsonResponse("fallback-model")
    assert.equal(resp.status, 200)
    assert.equal(resp.headers.get("Content-Type"), "application/json")
    const msg = await resp.json()
    assert.equal(msg.id, ctrl.msgId)
    assert.equal(msg.model, "google-ai-plan/gemini-4-neon")
    assert.equal(msg.stop_reason, "tool_use")
    assert.deepEqual(msg.usage, {
      input_tokens: 60,
      output_tokens: 30,
      cache_creation_input_tokens: 4,
      cache_read_input_tokens: 12,
    })
    assert.equal(msg.content.length, 3)
    assert.equal(msg.content[0].type, "thinking")
    assert.equal(msg.content[0].thinking, "Thinking 1. Thinking 2.")
    assert.ok(msg.content[0].signature.startsWith("oc_"))
    assert.deepEqual(msg.content[1], { type: "text", text: "Answer text" })
    assert.deepEqual(msg.content[2], { type: "tool_use", id: "toolu_json_1", name: "Read", input: { path: "a.js" } })

    // Fallback model when controller model is empty
    const emptyModel = makeAnthropicSseController({ model: "", inputTokens: 5, mode: "json" })
    emptyModel.pushText("ok")
    emptyModel.finish({ stopReason: "end_turn" })
    const fallbackMsg = await (await emptyModel.toJsonResponse("fallback-id")).json()
    assert.equal(fallbackMsg.model, "fallback-id")
    assert.equal(fallbackMsg.stop_reason, "end_turn")

    // Error status mapping parity in json mode
    const errorMappings = [
      ["authentication_error", 401],
      ["permission_error", 403],
      ["not_found_error", 404],
      ["invalid_request_error", 400],
      ["rate_limit_error", 429],
      ["overloaded_error", 503],
      ["api_error", 502],
    ]
    for (const [errType, expectedStatus] of errorMappings) {
      const errCtrl = makeAnthropicSseController({ model: "gemini-4-neon", inputTokens: 5, mode: "json" })
      errCtrl.pushText("partial")
      errCtrl.fail(`failed with ${errType}`, errType)
      const errResp = await errCtrl.toJsonResponse("gemini-4-neon")
      assert.equal(errResp.status, expectedStatus)
      const errBody = await errResp.json()
      assert.equal(errBody.error.type, errType)
    }
  })
})
