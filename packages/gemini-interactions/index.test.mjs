import { describe, expect, test } from "bun:test"
import { GeminiInteractionsPlugin, _internal } from "./index.mjs"
import {
  DEFAULT_BASE_URL,
  buildAuthHeaders,
  buildInteractionsRequest,
  createTurnMemory,
  detectClientProtocol,
  interactionsThinkingLevel,
  normalizeInteractionsBase,
} from "./protocol.mjs"

function sseResponse(events, status = 200) {
  const text = events.map((eventObj) => `event: ${eventObj.event_type}\ndata: ${JSON.stringify(eventObj)}\n\n`).join("")
  return new Response(text, {
    status,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  })
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}

function parseSseData(text) {
  const out = []
  for (const frame of text.split(/\r?\n\r?\n/)) {
    const lines = frame.split(/\r?\n/).filter((line) => line.startsWith("data:"))
    if (!lines.length) continue
    const data = lines.map((line) => line.slice(5).trim()).join("\n")
    if (!data || data === "[DONE]") {
      out.push(data)
      continue
    }
    out.push(JSON.parse(data))
  }
  return out
}

describe("URL normalization, auth headers, and config", () => {
  test("normalizes official and custom Interactions base URLs", () => {
    expect(normalizeInteractionsBase("")).toBe(DEFAULT_BASE_URL)
    expect(normalizeInteractionsBase("https://generativelanguage.googleapis.com")).toBe(
      "https://generativelanguage.googleapis.com/v1beta",
    )
    expect(normalizeInteractionsBase("https://generativelanguage.googleapis.com/v1beta/interactions")).toBe(
      "https://generativelanguage.googleapis.com/v1beta",
    )
    expect(normalizeInteractionsBase("https://proxy.example.com/api/v3/interactions?alt=sse")).toBe(
      "https://proxy.example.com/api/v3",
    )
    expect(detectClientProtocol("https://generativelanguage.googleapis.com/v1beta/responses")).toBe("responses")
    expect(detectClientProtocol("https://generativelanguage.googleapis.com/v1beta/chat/completions")).toBe("chat")
    expect(detectClientProtocol("https://generativelanguage.googleapis.com/v1beta/messages")).toBe("anthropic")
  })

  test("builds x-goog-api-key, bearer authorization, and custom headers", () => {
    const goog = buildAuthHeaders("AIza-key", "x-goog-api-key")
    expect(goog.get("x-goog-api-key")).toBe("AIza-key")
    expect(goog.get("authorization")).toBeNull()

    const bearer = buildAuthHeaders("tok-123", "authorization")
    expect(bearer.get("authorization")).toBe("Bearer tok-123")
    expect(bearer.get("x-goog-api-key")).toBeNull()

    const custom = buildAuthHeaders("secret-1", "x-custom-key", { "x-trace": "yes" })
    expect(custom.get("x-custom-key")).toBe("secret-1")
    expect(custom.get("x-trace")).toBe("yes")
  })

  test("config declares Responses primary, also Chat/Anthropic, and xhigh variants", async () => {
    const hooks = await GeminiInteractionsPlugin({}, {})
    const cfg = { provider: {} }
    await hooks.config(cfg)
    const providerCfg = cfg.provider["gemini-interactions"]
    expect(providerCfg.npm).toBe("@ai-sdk/openai")
    expect(providerCfg.api).toBe(DEFAULT_BASE_URL)
    expect(providerCfg.models["gemini-4-neon"].also).toEqual(["@ai-sdk/openai-compatible", "@ai-sdk/anthropic"])
    expect(Object.keys(providerCfg.models["gemini-4-neon"].variants)).toEqual(["minimal", "low", "medium", "high", "xhigh"])
    expect(providerCfg.models["gemini-4-neon"].limit.context).toBe(1048576)
    expect(Object.keys(providerCfg.models["gemini-3.1-pro-preview"].variants)).toEqual(["low", "medium", "high"])
  })
})

describe("provider.models hook", () => {
  test("fetches official /models and filters non-chat models", async () => {
    const seenUrls = []
    const seenHeaders = []
    const plugin = _internal.createPlugin({
      fetchImpl: async (url, init) => {
        seenUrls.push(String(url))
        seenHeaders.push(new Headers(init.headers))
        return jsonResponse({
          models: [
            {
              name: "models/gemini-4-neon",
              displayName: "Gemini 4 Neon",
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/gemini-3.1-pro-preview",
              displayName: "Gemini 3.1 Pro Preview",
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
              supportedGenerationMethods: ["generateContent"],
            },
            { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
            { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
            { name: "models/gemini-2.5-flash-tts", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-decision-2", supportedGenerationMethods: ["generateContent"] },
            { name: "models/imagen-4.0-generate", supportedGenerationMethods: ["predict"] },
          ],
        })
      },
    })
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "AIza-test" } })
    expect(seenUrls).toEqual(["https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000"])
    expect(seenHeaders[0].get("x-goog-api-key")).toBe("AIza-test")
    expect(Object.keys(models)).toEqual(["gemini-4-neon", "gemini-3.1-pro-preview"])
    expect(models["gemini-4-neon"].also).toEqual(["@ai-sdk/openai-compatible", "@ai-sdk/anthropic"])
    expect(Object.keys(models["gemini-4-neon"].variants)).toContain("xhigh")
  })

  test("custom baseUrl lists configured models without probing /models", async () => {
    let called = false
    const plugin = _internal.createPlugin({
      pluginOptions: {
        baseUrl: "https://custom.interactions.test/api/v3",
        authHeader: "authorization",
        models: [{ id: "gemini-4-neon", name: "Neon Custom", context: 2000000, output: 65536 }],
        modelMap: { "gemini-4-neon": "upstream-neon-v1" },
      },
      fetchImpl: async () => {
        called = true
        return jsonResponse({}, 500)
      },
    })
    const models = await plugin.provider.models({ models: {} }, { auth: { type: "api", key: "custom-key" } })
    expect(called).toBe(false)
    expect(Object.keys(models)).toEqual(["gemini-4-neon"])
    expect(models["gemini-4-neon"].limit.context).toBe(2000000)
    expect(Object.keys(models["gemini-4-neon"].variants)).toContain("xhigh")
  })
})

describe("Request building across Responses, Chat, and Anthropic", () => {
  test("builds Interactions payload from Responses with image, tools, xhigh, and response format", () => {
    const payload = buildInteractionsRequest(
      "responses",
      {
        model: "gemini-4-neon",
        stream: true,
        instructions: "Be concise.",
        reasoning: { effort: "xhigh" },
        max_output_tokens: 4096,
        temperature: 0.2,
        top_p: 0.9,
        tool_choice: { type: "function", name: "lookup" },
        text: { format: { type: "json_schema", schema: { type: "object", properties: { ok: { type: "boolean" } } } } },
        tools: [
          {
            type: "function",
            name: "lookup",
            description: "Look up data",
            parameters: { type: "object", properties: { q: { type: "string" } }, additionalProperties: false },
          },
        ],
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: "Describe this image" },
              { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" },
            ],
          },
        ],
      },
      { logicalModel: "gemini-4-neon", upstreamModel: "gemini-4-neon", sessionKey: "s1", headerEffort: "" },
    )

    expect(payload.store).toBe(false)
    expect(payload.stream).toBe(true)
    expect(payload.system_instruction).toBe("Be concise.")
    expect(payload.generation_config).toEqual({
      max_output_tokens: 4096,
      temperature: 0.2,
      top_p: 0.9,
      tool_choice: { allowed_tools: { mode: "any", tools: ["lookup"] } },
      thinking_level: "xhigh",
      thinking_summaries: "auto",
    })
    expect(payload.tools[0].parameters.additionalProperties).toBe(false)
    expect(payload.response_format).toEqual({
      type: "text",
      mime_type: "application/json",
      schema: { type: "object", properties: { ok: { type: "boolean" } } },
    })
    expect(payload.input).toEqual([
      {
        type: "user_input",
        content: [
          { type: "text", text: "Describe this image" },
          { type: "image", mime_type: "image/png", data: "iVBORw0KGgo=" },
        ],
      },
    ])
  })

  test("builds Interactions payload from Chat Completions and clamps xhigh on Gemini 3", () => {
    expect(interactionsThinkingLevel("gemini-3.1-pro-preview", "xhigh")).toBe("high")
    expect(interactionsThinkingLevel("gemini-4-neon", "xhigh")).toBe("xhigh")

    const payload = buildInteractionsRequest(
      "chat",
      {
        model: "gemini-3.1-pro-preview",
        stream: false,
        reasoning_effort: "xhigh",
        max_completion_tokens: 2048,
        stop: ["END"],
        tool_choice: "required",
        tools: [{ type: "function", function: { name: "ping", parameters: { type: "object" } } }],
        messages: [
          { role: "system", content: "System rule" },
          { role: "user", content: "Hello" },
        ],
      },
      { logicalModel: "gemini-3.1-pro-preview", upstreamModel: "gemini-3.1-pro-preview", sessionKey: "", headerEffort: "" },
    )

    expect(payload.store).toBe(false)
    expect(payload.system_instruction).toBe("System rule")
    expect(payload.generation_config.thinking_level).toBe("high")
    expect(payload.generation_config.thinking_summaries).toBe("auto")
    expect(payload.generation_config.tool_choice).toBe("any")
    expect(payload.generation_config.stop_sequences).toEqual(["END"])
  })

  test("builds Interactions payload from Anthropic Messages including image, tool_result, and disabled thinking", () => {
    const payload = buildInteractionsRequest(
      "anthropic",
      {
        model: "gemini-4-neon",
        max_tokens: 1024,
        system: [{ type: "text", text: "Anthropic system" }],
        thinking: { type: "disabled" },
        tools: [{ name: "calc", description: "Calculate", input_schema: { type: "object", properties: { x: { type: "number" } } } }],
        tool_choice: { type: "tool", name: "calc" },
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "See pic" },
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/4AAQ" } },
            ],
          },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_1", name: "calc", input: { x: 7 } }],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "49", is_error: true }],
          },
        ],
      },
      { logicalModel: "gemini-4-neon", upstreamModel: "gemini-4-neon", sessionKey: "", headerEffort: "" },
    )

    expect(payload.store).toBe(false)
    expect(payload.system_instruction).toBe("Anthropic system")
    expect(payload.generation_config.thinking_level).toBe("minimal")
    expect(payload.generation_config.thinking_summaries).toBeUndefined()
    expect(payload.generation_config.tool_choice).toEqual({ allowed_tools: { mode: "any", tools: ["calc"] } })
    expect(payload.input[0]).toEqual({
      type: "user_input",
      content: [
        { type: "text", text: "See pic" },
        { type: "image", mime_type: "image/jpeg", data: "/9j/4AAQ" },
      ],
    })
    expect(payload.input[1]).toEqual({ type: "function_call", id: "toolu_1", name: "calc", arguments: { x: 7 } })
    expect(payload.input[2]).toEqual({
      type: "function_result",
      call_id: "toolu_1",
      name: "calc",
      result: "49",
      is_error: true,
    })
  })
})

describe("Streaming, non-streaming, tool order, and multi-turn thought signature replay", () => {
  test("Responses multi-turn replays native thought signature without emitting fake encrypted_content", async () => {
    const seenBodies = []
    const plugin = _internal.createPlugin({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body)
        seenBodies.push(body)
        if (seenBodies.length === 1) {
          return sseResponse([
            { event_type: "interaction.created", interaction: { id: "int_r1", model: "gemini-4-neon", status: "in_progress" } },
            { event_type: "step.start", index: 0, step: { type: "thought" } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_summary", content: { type: "text", text: "Plan weather lookup" } } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "sig_resp_1" } },
            { event_type: "step.stop", index: 0 },
            { event_type: "step.start", index: 1, step: { type: "function_call", id: "call_a", name: "weather", arguments: {} } },
            { event_type: "step.start", index: 2, step: { type: "function_call", id: "call_b", name: "clock", arguments: {} } },
            { event_type: "step.delta", index: 2, delta: { type: "arguments_delta", arguments: '{"tz":"UTC"}' } },
            { event_type: "step.stop", index: 2 },
            { event_type: "step.delta", index: 1, delta: { type: "arguments_delta", arguments: '{"city":"Tokyo"}' } },
            { event_type: "step.stop", index: 1 },
            {
              event_type: "interaction.completed",
              interaction: {
                id: "int_r1",
                status: "requires_action",
                usage: { total_input_tokens: 120, total_cached_tokens: 20, total_output_tokens: 15, total_thought_tokens: 45 },
              },
            },
          ])
        }
        return jsonResponse({
          id: "int_r2",
          object: "interaction",
          model: "gemini-4-neon",
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "Tokyo is 22C." }] }],
          usage: { total_input_tokens: 180, total_cached_tokens: 100, total_output_tokens: 10, total_thought_tokens: 0 },
        })
      },
    })

    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "AIza-resp" }), {})
    const turn1Res = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      headers: { "x-magpie-session": "sess_resp" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: true,
        reasoning: { effort: "xhigh" },
        input: [{ role: "user", content: "Tokyo weather and UTC time?" }],
        tools: [
          { type: "function", name: "weather", parameters: { type: "object" } },
          { type: "function", name: "clock", parameters: { type: "object" } },
        ],
      }),
    })
    expect(turn1Res.status).toBe(200)
    const turn1Events = parseSseData(await turn1Res.text())
    const completed = turn1Events.find((eventObj) => eventObj.type === "response.completed")
    expect(completed).toBeDefined()
    expect(completed.response.usage).toEqual({
      input_tokens: 120,
      input_tokens_details: { cached_tokens: 20 },
      output_tokens: 60,
      output_tokens_details: { reasoning_tokens: 45 },
      total_tokens: 180,
    })
    const reasoningItem = completed.response.output.find((item) => item.type === "reasoning")
    expect(reasoningItem.encrypted_content).toBeUndefined()
    const fnItems = completed.response.output.filter((item) => item.type === "function_call")
    expect(fnItems.map((item) => item.call_id)).toEqual(["call_a", "call_b"])

    const turn2Res = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      headers: { "x-magpie-session": "sess_resp" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        input: [
          { role: "user", content: "Tokyo weather and UTC time?" },
          { type: "function_call", call_id: "call_a", name: "weather", arguments: '{"city":"Tokyo"}' },
          { type: "function_call", call_id: "call_b", name: "clock", arguments: '{"tz":"UTC"}' },
          { type: "function_call_output", call_id: "call_a", output: "22C" },
          { type: "function_call_output", call_id: "call_b", output: "12:00Z" },
        ],
      }),
    })
    expect(turn2Res.status).toBe(200)
    const turn2Json = await turn2Res.json()
    expect(turn2Json.output[0].content[0].text).toBe("Tokyo is 22C.")
    expect(seenBodies[1].input[1]).toEqual({
      type: "thought",
      signature: "sig_resp_1",
      summary: [{ type: "text", text: "Plan weather lookup" }],
    })
    expect(seenBodies[1].input[2]).toEqual({
      type: "function_call",
      id: "call_a",
      name: "weather",
      arguments: { city: "Tokyo" },
    })
  })

  test("Chat multi-turn replays interleaved native steps without mutating tool_call IDs, and skips if edited", async () => {
    const seenBodies = []
    const plugin = _internal.createPlugin({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body)
        seenBodies.push(body)
        if (seenBodies.length === 1) {
          return sseResponse([
            { event_type: "interaction.created", interaction: { id: "int_c1", model: "gemini-4-neon", status: "in_progress" } },
            { event_type: "step.start", index: 0, step: { type: "thought" } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_summary", content: { type: "text", text: "First thought" } } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "sig_chat_1" } },
            { event_type: "step.stop", index: 0 },
            { event_type: "step.start", index: 1, step: { type: "model_output" } },
            { event_type: "step.delta", index: 1, delta: { type: "text", text: "Checking..." } },
            { event_type: "step.stop", index: 1 },
            { event_type: "step.start", index: 2, step: { type: "function_call", id: "call_c1", name: "step_one", arguments: {} } },
            { event_type: "step.delta", index: 2, delta: { type: "arguments_delta", arguments: '{"n":1}' } },
            { event_type: "step.stop", index: 2 },
            { event_type: "step.start", index: 3, step: { type: "thought" } },
            { event_type: "step.delta", index: 3, delta: { type: "thought_signature", signature: "sig_chat_2" } },
            { event_type: "step.stop", index: 3 },
            { event_type: "step.start", index: 4, step: { type: "function_call", id: "call_c2", name: "step_two", arguments: {} } },
            { event_type: "step.delta", index: 4, delta: { type: "arguments_delta", arguments: '{"n":2}' } },
            { event_type: "step.stop", index: 4 },
            {
              event_type: "interaction.completed",
              interaction: {
                id: "int_c1",
                status: "requires_action",
                usage: { total_input_tokens: 50, total_output_tokens: 12, total_thought_tokens: 8 },
              },
            },
          ])
        }
        return jsonResponse({
          id: "int_c2",
          object: "interaction",
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "Done." }] }],
          usage: { total_input_tokens: 80, total_output_tokens: 4, total_thought_tokens: 0 },
        })
      },
    })

    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "AIza-chat" }), {})
    const turn1 = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "Run both" }] }),
    })
    const turn1Json = await turn1.json()
    expect(turn1Json.choices[0].message.reasoning_content).toBe("First thought")
    expect(turn1Json.choices[0].message.tool_calls.map((tc) => tc.id)).toEqual(["call_c1", "call_c2"])
    expect(turn1Json.usage.completion_tokens).toBe(20)
    expect(turn1Json.usage.completion_tokens_details.reasoning_tokens).toBe(8)

    await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [
          { role: "user", content: "Run both" },
          {
            role: "assistant",
            content: "Checking...",
            tool_calls: [
              { id: "call_c1", type: "function", function: { name: "step_one", arguments: '{"n":1}' } },
              { id: "call_c2", type: "function", function: { name: "step_two", arguments: '{"n":2}' } },
            ],
          },
          { role: "tool", tool_call_id: "call_c1", content: "ok1" },
          { role: "tool", tool_call_id: "call_c2", content: "ok2" },
        ],
      }),
    })
    expect(seenBodies[1].input.map((step) => step.type)).toEqual([
      "user_input",
      "thought",
      "model_output",
      "function_call",
      "thought",
      "function_call",
      "function_result",
      "function_result",
    ])
    expect(seenBodies[1].input[1].signature).toBe("sig_chat_1")
    expect(seenBodies[1].input[4].signature).toBe("sig_chat_2")

    await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        messages: [
          { role: "user", content: "Run both" },
          {
            role: "assistant",
            content: "EDITED TEXT",
            tool_calls: [
              { id: "call_c1", type: "function", function: { name: "step_one", arguments: '{"n":1}' } },
              { id: "call_c2", type: "function", function: { name: "step_two", arguments: '{"n":2}' } },
            ],
          },
          { role: "tool", tool_call_id: "call_c1", content: "ok1" },
          { role: "tool", tool_call_id: "call_c2", content: "ok2" },
        ],
      }),
    })
    expect(seenBodies[2].input.some((step) => step.type === "thought")).toBe(false)
  })

  test("Anthropic streaming and Turn 2 replay preserve thinking without redacted_thinking pollution", async () => {
    const seenBodies = []
    const plugin = _internal.createPlugin({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body)
        seenBodies.push(body)
        if (seenBodies.length === 1) {
          return sseResponse([
            { event_type: "interaction.created", interaction: { id: "int_a1", status: "in_progress" } },
            { event_type: "step.start", index: 0, step: { type: "thought" } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_summary", content: { type: "text", text: "Think A" } } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "sig_anth_1" } },
            { event_type: "step.stop", index: 0 },
            { event_type: "step.start", index: 1, step: { type: "function_call", id: "toolu_a1", name: "read", arguments: {} } },
            { event_type: "step.delta", index: 1, delta: { type: "arguments_delta", arguments: '{"path":"a.txt"}' } },
            { event_type: "step.stop", index: 1 },
            {
              event_type: "interaction.completed",
              interaction: {
                id: "int_a1",
                status: "requires_action",
                usage: { total_input_tokens: 100, total_cached_tokens: 30, total_output_tokens: 10, total_thought_tokens: 20 },
              },
            },
          ])
        }
        return jsonResponse({
          id: "int_a2",
          object: "interaction",
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "File read." }] }],
          usage: { total_input_tokens: 150, total_cached_tokens: 50, total_output_tokens: 5, total_thought_tokens: 0 },
        })
      },
    })

    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "AIza-anth" }), {})
    const turn1 = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        max_tokens: 1024,
        stream: true,
        output_config: { effort: "xhigh" },
        messages: [{ role: "user", content: "Read a.txt" }],
      }),
    })
    const turn1Text = await turn1.text()
    expect(turn1Text).not.toContain("redacted_thinking")
    const events = parseSseData(turn1Text)
    const msgDelta = events.find((eventObj) => eventObj.type === "message_delta")
    expect(msgDelta.delta.stop_reason).toBe("tool_use")
    expect(msgDelta.usage).toEqual({
      input_tokens: 70,
      cache_read_input_tokens: 30,
      output_tokens: 30,
      output_tokens_details: { reasoning_tokens: 20 },
    })

    const turn2 = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        max_tokens: 1024,
        stream: false,
        messages: [
          { role: "user", content: "Read a.txt" },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Think A" },
              { type: "tool_use", id: "toolu_a1", name: "read", input: { path: "a.txt" } },
            ],
          },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a1", content: "hello" }] },
        ],
      }),
    })
    const turn2Json = await turn2.json()
    expect(turn2Json.content[0].text).toBe("File read.")
    expect(seenBodies[1].input[1]).toEqual({
      type: "thought",
      signature: "sig_anth_1",
      summary: [{ type: "text", text: "Think A" }],
    })
  })

  test("Responses restores parallel calls after Magpie decodes the second call's arguments", async () => {
    const model = "gemini-4-neon"
    const steps = [
      { type: "thought", signature: "sig_one" },
      { type: "function_call", id: "call_one", name: "first", arguments: {} },
      { type: "thought", signature: "sig_two" },
      { type: "function_call", id: "call_two", name: "second", arguments: { arguments: "{}", label: "{}" } },
    ]
    const requests = []
    const plugin = _internal.createPlugin({
      fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(init.body))
        if (requests.length === 1) {
          return sseResponse([
            { event_type: "interaction.created", interaction: { id: "turn_one", model } },
            ...steps.flatMap((step, index) => [
              { event_type: "step.start", index, step },
              { event_type: "step.stop", index },
            ]),
            { event_type: "interaction.completed", interaction: { id: "turn_one", status: "requires_action" } },
          ])
        }
        return jsonResponse({ id: "turn_two", model, status: "completed", steps: [] })
      },
    })
    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "test" }), {})
    const send = (body) => loaded.fetch("https://example.com/v1/responses", {
      method: "POST",
      body: JSON.stringify({ model, ...body }),
    })
    const user = { role: "user", content: "Run both" }
    const response = await send({
      stream: true,
      input: [user],
      tools: [
        { type: "function", name: "first", parameters: { type: "object" } },
        {
          type: "function",
          name: "second",
          parameters: {
            type: "object",
            properties: {
              arguments: { type: "string", description: "A JSON object, written as JSON text." },
              label: { type: "string" },
            },
          },
        },
      ],
    })
    const events = parseSseData(await response.text())
    const { output } = events.find((event) => event.type === "response.completed").response
    const calls = output.filter((item) => item.type === "function_call")
    expect(calls.map((call) => call.call_id)).toEqual(["call_one", "call_two"])
    const args = JSON.parse(calls[1].arguments)
    expect(args).toEqual({ arguments: "{}", label: "{}" })
    args.arguments = JSON.parse(args.arguments)
    calls[1].arguments = JSON.stringify(args)
    const results = calls.map((call) => ({ type: "function_call_output", call_id: call.call_id, output: "ok" }))
    await send({ input: [user, ...calls, ...results] })
    expect(requests[1].input.slice(1, 5)).toEqual(steps)
    expect(requests[1].input.slice(5).map((step) => step.call_id)).toEqual(["call_one", "call_two"])

    calls[1].arguments = JSON.stringify({ ...args, label: {} })
    await send({ input: [user, ...output, ...results] })
    expect(requests[2].input.some((step) => step.type === "thought")).toBe(false)
    expect(requests[2].input[2].arguments).toEqual({ arguments: {}, label: {} })
  })

  test("only Magpie JSON text fields accept the decoded value from the original turn", () => {
    const memory = createTurnMemory()
    const model = "gemini-4-neon"
    const objectHint = "A JSON object, written as JSON text."
    const valueHint = "A JSON value, written as JSON text. Include the quotes of a JSON string."
    const properties = {
      data: { type: "string", description: `Input (${objectHint})` },
      values: { type: "array", items: { type: "string", description: valueHint } },
      text: { type: "string", description: `Text (${valueHint})` },
      note: { type: "string", description: `Example: ${objectHint}` },
      other: { type: "object", description: objectHint },
      invalid: { type: "string", description: objectHint },
    }
    const tools = [{ name: "second", parameters: { type: "object", properties } }]
    const original = {
      data: '{"items":{}}', values: ["42", "false", "null", "[]", "bad"], text: '"42"',
      note: "{}", other: "{}", invalid: "[]",
    }
    const steps = [
      { type: "thought", signature: "sig_parallel" },
      { type: "function_call", id: "one", name: "first", arguments: { data: "{}" } },
      { type: "function_call", id: "two", name: "second", arguments: original },
    ]
    const decoded = { ...original, data: { items: {} }, values: [42, false, null, [], "bad"], text: "42" }
    const first = { id: "one", name: "first", args: { data: "{}" } }
    const second = { id: "two", name: "second", args: decoded }
    const lookup = (calls, selectedModel = model) => memory.lookupTurn({ model: selectedModel, callIds: ["one", "two"], calls })
    memory.rememberTurn({ model, steps })
    expect(lookup([first, second])).toBeNull()
    memory.rememberTurn({ model, steps, tools })
    expect(lookup([first, second])).toEqual(steps)
    expect(lookup([first, { ...second, args: original }])).toEqual(steps)
    for (const edit of [{ data: { items: [] } }, { text: 42 }, { note: {} }, { other: {} }, { invalid: [] }]) {
      expect(lookup([first, { ...second, args: { ...decoded, ...edit } }])).toBeNull()
    }
    expect(lookup([{ ...first, args: { data: {} } }, second])).toBeNull()
    expect(lookup([first, { ...second, name: "first" }])).toBeNull()
    expect(lookup([first, { ...second, id: "three" }])).toBeNull()
    expect(lookup([second, first])).toBeNull()
    expect(lookup([first])).toBeNull()
    expect(lookup([first, second], "other-model")).toBeNull()
  })

  test("memory isolates thought signatures across different models", () => {
    const memory = createTurnMemory()
    memory.rememberTurn({
      model: "gemini-4-neon",
      steps: [
        { type: "thought", signature: "sig_only_neon" },
        { type: "function_call", id: "call_iso", name: "fn", arguments: {} },
      ],
    })
    expect(
      memory.lookupTurn({
        callIds: ["call_iso"],
        visibleText: "",
        calls: [{ id: "call_iso", name: "fn", args: {} }],
        model: "gemini-3.1-pro-preview",
      }),
    ).toBeNull()
  })
})

describe("Multi-hop requires_continuation, 400 thinking downgrade, custom modelMap, and errors", () => {
  test("executes multi-hop continuation with single client header, merged usage, and Turn 2 replay", async () => {
    const seenBodies = []
    const plugin = _internal.createPlugin({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body)
        seenBodies.push(body)
        if (seenBodies.length === 1) {
          return sseResponse([
            { event_type: "interaction.created", interaction: { id: "int_h1", status: "in_progress" } },
            { event_type: "step.start", index: 0, step: { type: "thought" } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_summary", content: { type: "text", text: "Hop 1 thought" } } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "sig_hop1" } },
            { event_type: "step.stop", index: 0 },
            {
              event_type: "interaction.completed",
              interaction: {
                id: "int_h1",
                status: "requires_continuation",
                continuation_token: "tok_hop_1",
                usage: { total_input_tokens: 100, total_cached_tokens: 20, total_output_tokens: 5, total_thought_tokens: 30 },
              },
            },
          ])
        }
        if (seenBodies.length === 2) {
          return sseResponse([
            { event_type: "interaction.created", interaction: { id: "int_h2", status: "in_progress" } },
            { event_type: "step.start", index: 0, step: { type: "model_output" } },
            { event_type: "step.delta", index: 0, delta: { type: "text", text: "Continuing..." } },
            { event_type: "step.stop", index: 0 },
            { event_type: "step.start", index: 1, step: { type: "function_call", id: "call_hop2", name: "echo", arguments: {} } },
            { event_type: "step.delta", index: 1, delta: { type: "arguments_delta", arguments: '{"v":1}' } },
            { event_type: "step.stop", index: 1 },
            {
              event_type: "interaction.completed",
              interaction: {
                id: "int_h2",
                status: "requires_action",
                usage: { total_input_tokens: 140, total_cached_tokens: 40, total_output_tokens: 10, total_thought_tokens: 5 },
              },
            },
          ])
        }
        return jsonResponse({
          id: "int_h3",
          object: "interaction",
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "All done" }] }],
        })
      },
    })

    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "AIza-hop" }), {})
    const res = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", stream: true, input: "Go" }),
    })
    const events = parseSseData(await res.text())
    expect(events.filter((eventObj) => eventObj.type === "response.created")).toHaveLength(1)
    expect(seenBodies[1].continuation_token).toBe("tok_hop_1")
    expect(seenBodies[1].store).toBe(false)
    const completed = events.find((eventObj) => eventObj.type === "response.completed")
    expect(completed.response.usage).toEqual({
      input_tokens: 140,
      input_tokens_details: { cached_tokens: 40 },
      output_tokens: 50,
      output_tokens_details: { reasoning_tokens: 35 },
      total_tokens: 190,
    })

    await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        input: [
          { role: "user", content: "Go" },
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "Continuing..." }] },
          { type: "function_call", call_id: "call_hop2", name: "echo", arguments: '{"v":1}' },
          { type: "function_call_output", call_id: "call_hop2", output: "ok" },
        ],
      }),
    })
    expect(seenBodies[2].input.map((step) => step.type)).toEqual([
      "user_input",
      "thought",
      "model_output",
      "function_call",
      "function_result",
    ])
    expect(seenBodies[2].input[1].signature).toBe("sig_hop1")
  })

  test("guards against stalled continuation_token and respects AbortSignal", async () => {
    const plugin = _internal.createPlugin({
      fetchImpl: async () =>
        jsonResponse({
          id: "int_stall",
          object: "interaction",
          status: "requires_continuation",
          continuation_token: "same_tok",
          steps: [],
        }),
    })
    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "AIza-stall" }), {})
    const stalledRes = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "hi" }] }),
    })
    expect(stalledRes.status).toBe(502)
    const stalledErr = await stalledRes.json()
    expect(stalledErr.error.code).toBe("continuation_stall")

    const controller = new AbortController()
    const abortPlugin = _internal.createPlugin({
      fetchImpl: async (_url, init) => {
        if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError")
        controller.abort()
        return jsonResponse({
          id: "int_abort",
          object: "interaction",
          status: "requires_continuation",
          continuation_token: "tok_next",
          steps: [],
        })
      },
    })
    const abortLoaded = await abortPlugin.auth.loader(async () => ({ type: "api", key: "AIza-abort" }), {})
    await expect(
      abortLoaded.fetch("https://generativelanguage.googleapis.com/v1beta/chat/completions", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "hi" }] }),
      }),
    ).rejects.toThrow()
  })

  test("downgrades refused thinking_level minimal->low and xhigh->high on HTTP 400 and caches fallback", async () => {
    const levels = []
    const plugin = _internal.createPlugin({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body)
        const level = body.generation_config?.thinking_level
        levels.push(level)
        if (level === "minimal") {
          return jsonResponse(
            { error: { code: 400, status: "INVALID_ARGUMENT", message: "Thinking level is unsupported: THINKING_LEVEL_MINIMAL" } },
            400,
          )
        }
        if (level === "xhigh") {
          return jsonResponse(
            { error: { code: 400, status: "INVALID_ARGUMENT", message: "thinking_level XHIGH is not supported by this model" } },
            400,
          )
        }
        return jsonResponse({
          id: "int_lvl",
          object: "interaction",
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: `ok:${level}` }] }],
        })
      },
    })
    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "AIza-lvl" }), {})

    const res1 = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-3.1-pro-preview", reasoning: { effort: "none" }, input: "hi" }),
    })
    expect(res1.status).toBe(200)
    expect((await res1.json()).output[0].content[0].text).toBe("ok:low")

    const res2 = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-3.1-pro-preview", reasoning: { effort: "none" }, input: "hi again" }),
    })
    expect(res2.status).toBe(200)

    const res3 = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", reasoning: { effort: "xhigh" }, input: "deep" }),
    })
    expect(res3.status).toBe(200)
    expect((await res3.json()).output[0].content[0].text).toBe("ok:high")
    expect(levels).toEqual(["minimal", "low", "low", "xhigh", "high"])
  })

  test("supports custom baseUrl, Bearer authHeader, modelMap, and upstream error passthrough", async () => {
    const seen = []
    const plugin = _internal.createPlugin({
      pluginOptions: {
        baseUrl: "https://relay.example.com/api/v3",
        authHeader: "authorization",
        modelMap: { "gemini-4-neon": "mapped-neon-endpoint" },
      },
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body)
        seen.push({ url: String(url), headers: new Headers(init.headers), body })
        if (body.input[0]?.content?.[0]?.text === "rate-limit") {
          return jsonResponse({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }, 429, {
            "retry-after": "12",
          })
        }
        return jsonResponse({
          id: "int_map",
          object: "interaction",
          model: body.model,
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "Mapped ok" }] }],
        })
      },
    })

    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "relay-secret" }), {})
    const okRes = await loaded.fetch("https://relay.example.com/api/v3/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "hello" }] }),
    })
    expect(okRes.status).toBe(200)
    const okJson = await okRes.json()
    expect(okJson.model).toBe("gemini-4-neon")
    expect(seen[0].url).toBe("https://relay.example.com/api/v3/interactions")
    expect(seen[0].headers.get("authorization")).toBe("Bearer relay-secret")
    expect(seen[0].headers.get("x-goog-api-key")).toBeNull()
    expect(seen[0].body.model).toBe("mapped-neon-endpoint")

    const errRes = await loaded.fetch("https://relay.example.com/api/v3/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", stream: false, messages: [{ role: "user", content: "rate-limit" }] }),
    })
    expect(errRes.status).toBe(429)
    expect(errRes.headers.get("retry-after")).toBe("12")
    const errJson = await errRes.json()
    expect(errJson.error.message).toContain("Quota exceeded")
  })

  test("usage hook checks official Google key, marks 401 expired, and skips probing custom baseUrl", async () => {
    const okPlugin = _internal.createPlugin({
      fetchImpl: async () => jsonResponse({ models: [{ name: "models/gemini-4-neon" }] }),
    })
    expect(await okPlugin.auth.usage(async () => ({ type: "api", key: "AIza-ok" }), {})).toEqual({
      plan: "Google AI Studio API key",
      windows: [],
    })

    const expiredPlugin = _internal.createPlugin({
      fetchImpl: async () => jsonResponse({ error: { message: "bad key" } }, 401),
    })
    const expired = await expiredPlugin.auth.usage(async () => ({ type: "api", key: "AIza-bad" }), {})
    expect(expired.signIn).toBe("expired")

    let customCalled = false
    const customPlugin = _internal.createPlugin({
      pluginOptions: { baseUrl: "https://relay.example.com/v1beta" },
      fetchImpl: async () => {
        customCalled = true
        return jsonResponse({}, 500)
      },
    })
    expect(await customPlugin.auth.usage(async () => ({ type: "api", key: "k" }), {})).toEqual({
      plan: "Custom Interactions endpoint",
      windows: [],
    })
    expect(customCalled).toBe(false)
  })

  test("maps budget_exceeded/incomplete, stream errors, x-magpie-effort fallback, and silent thought signatures", async () => {
    const seenBodies = []
    const plugin = _internal.createPlugin({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body)
        seenBodies.push(body)
        const prompt = body.input[0]?.content?.[0]?.text
        if (prompt === "truncate") {
          return sseResponse([
            { event_type: "interaction.created", interaction: { id: "int_trunc", status: "in_progress" } },
            { event_type: "step.start", index: 0, step: { type: "thought" } },
            { event_type: "step.delta", index: 0, delta: { type: "thought_signature", signature: "sig_silent_1" } },
            { event_type: "step.stop", index: 0 },
            { event_type: "step.start", index: 1, step: { type: "model_output" } },
            { event_type: "step.delta", index: 1, delta: { type: "text", text: "Cut off" } },
            { event_type: "step.stop", index: 1 },
            { event_type: "interaction.completed", interaction: { id: "int_trunc", status: "budget_exceeded" } },
          ])
        }
        if (prompt === "fail-stream") {
          return sseResponse([
            { event_type: "interaction.created", interaction: { id: "int_err", status: "in_progress" } },
            { event_type: "error", error: { code: "resource_exhausted", message: "Too many requests" } },
          ])
        }
        return jsonResponse({
          id: "int_ok",
          object: "interaction",
          status: "completed",
          steps: [{ type: "model_output", content: [{ type: "text", text: "Resumed" }] }],
        })
      },
    })
    const loaded = await plugin.auth.loader(async () => ({ type: "api", key: "AIza-edge" }), {})

    const truncRes = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      headers: { "x-magpie-effort": "xhigh", "x-magpie-session": "sess_silent" },
      body: JSON.stringify({ model: "gemini-4-neon", stream: true, input: "truncate" }),
    })
    const truncEvents = parseSseData(await truncRes.text())
    expect(seenBodies[0].generation_config.thinking_level).toBe("xhigh")
    const incomplete = truncEvents.find((eventObj) => eventObj.type === "response.incomplete")
    expect(incomplete.response.status).toBe("incomplete")
    expect(incomplete.response.incomplete_details.reason).toBe("max_output_tokens")

    await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      headers: { "x-magpie-session": "sess_silent" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        stream: false,
        input: [
          { role: "user", content: "truncate" },
          { role: "assistant", content: [{ type: "output_text", text: "Cut off" }] },
          { role: "user", content: "continue" },
        ],
      }),
    })
    expect(seenBodies[1].input[1]).toEqual({ type: "thought", signature: "sig_silent_1" })

    const errNonStream = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/anthropic/messages", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", max_tokens: 100, stream: false, messages: [{ role: "user", content: "fail-stream" }] }),
    })
    expect(errNonStream.status).toBe(429)

    const errStream = await loaded.fetch("https://generativelanguage.googleapis.com/v1beta/responses", {
      method: "POST",
      body: JSON.stringify({ model: "gemini-4-neon", stream: true, input: "fail-stream" }),
    })
    const errEvents = parseSseData(await errStream.text())
    expect(errEvents.some((eventObj) => eventObj.type === "response.failed")).toBe(true)
  })

  test("exports OpenCode 2.x default {id, setup} via opencode2.mjs", async () => {
    const mod = await import("./opencode2.mjs")
    expect(mod.default?.id).toBe("@magpie-community/opencode-gemini-interactions-auth")
    expect(typeof mod.default?.setup).toBe("function")
  })
})
