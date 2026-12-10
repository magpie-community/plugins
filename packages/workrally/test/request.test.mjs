import { describe, expect, test } from "bun:test"
import {
  chatHeaders,
  clampOutputTokens,
  dropsReasoningEffort,
  isChatUrl,
  isClaude,
  isGemini,
  modelExtraParams,
  modelFamily,
  normalizeChatBody,
  resolveReasoningEffort,
  sanitizeSchema,
  venusWrapBody,
} from "../lib/request.mjs"

const messages = [{ role: "user", content: "hi" }]

describe("modelFamily / model flags", () => {
  test("maps ids to families like the desktop app", () => {
    expect(modelFamily("glm-5.3-external")).toBe("glm")
    expect(modelFamily("deepseek-v4.1-flash-official")).toBe("deepseek")
    expect(modelFamily("MiniMax-M4")).toBe("minimax")
    expect(modelFamily("anthropic/claude-sonnet-4-6")).toBe("claude")
    expect(modelFamily("hy4")).toBe("other")
    expect(isClaude("anthropic/claude-3-5")).toBe(true)
    expect(isClaude("glm-5.3")).toBe(false)
    expect(isGemini("gemini-2.5-pro")).toBe(true)
  })

  test("knows which models take no reasoning_effort", () => {
    expect(dropsReasoningEffort("minimax-m3-external")).toBe(true)
    expect(dropsReasoningEffort("gpt-5.5")).toBe(true)
    expect(dropsReasoningEffort("gpt-5.4")).toBe(false)
    expect(dropsReasoningEffort("glm-5.3")).toBe(false)
  })
})

describe("modelExtraParams", () => {
  test("gives claude and deepseek a thinking toggle with high effort", () => {
    expect(modelExtraParams("claude-sonnet-4-6")).toEqual({ thinking_enabled: true, reasoning_effort: "high" })
    expect(modelExtraParams("deepseek-v4.1-flash-official")).toEqual({ thinking_enabled: true, reasoning_effort: "high" })
  })

  test("gives the other thinking families the toggle only", () => {
    expect(modelExtraParams("glm-5.3")).toEqual({ thinking_enabled: true })
    expect(modelExtraParams("hunyuan-t1")).toEqual({ thinking_enabled: true })
  })

  test("gives gemini-3 its medium effort", () => {
    expect(modelExtraParams("gemini-3-pro")).toEqual({ reasoning_effort: "medium" })
    expect(modelExtraParams("gemini-2.5-pro")).toEqual({})
  })

  test("stays out of the way for -external and unknown models", () => {
    expect(modelExtraParams("glm-5.3-external")).toEqual({})
    expect(modelExtraParams("hy4")).toEqual({})
    expect(modelExtraParams("")).toEqual({})
  })

  test("refuses to switch thinking on when the catalogue says it cannot", () => {
    expect(modelExtraParams("deepseek-v4", { reasoning: false })).toEqual({})
    expect(modelExtraParams("deepseek-v4", { thinking: false })).toEqual({})
  })
})

describe("resolveReasoningEffort", () => {
  test("keeps the agent's effort when the model offers it", () => {
    expect(resolveReasoningEffort("low", { model: "glm-5.3", efforts: ["max", "high", "low"] })).toBe("low")
  })

  test("falls back to the model default when the effort is not offered", () => {
    expect(resolveReasoningEffort("max", { model: "hy4", efforts: ["low", "high"] })).toBe("high")
  })

  test("uses a workrally profile when the catalogue has none", () => {
    expect(resolveReasoningEffort(undefined, { model: "deepseek-v4.1-flash-official" })).toBe("max")
    expect(resolveReasoningEffort(undefined, { model: "hy4-flash" })).toBe("high")
    expect(resolveReasoningEffort(undefined, { model: "unknown-model" })).toBeNull()
  })
})

describe("venusWrapBody", () => {
  test("adds the billing identity the proxy expects", () => {
    const body = venusWrapBody({ model: "glm-5.3-external", messages })
    expect(body.agent_id).toBe("workrally-desktop")
    expect(body.agentId).toBe("workrally-desktop")
    expect(body.source).toBe("main")
    expect(body.project_id).toBe("")
    expect(typeof body.session_id).toBe("string")
    expect(body.session_id.length).toBeGreaterThan(8)
    expect(typeof body.run_id).toBe("string")
  })

  test("keeps an identity the caller already put in place", () => {
    const body = venusWrapBody({ model: "x", messages, session_id: "s1", project_id: "p1", source: "subagent" })
    expect(body.session_id).toBe("s1")
    expect(body.project_id).toBe("p1")
    expect(body.source).toBe("subagent")
  })

  test("merges extra_params without dropping what the agent sent", () => {
    const body = venusWrapBody({ model: "deepseek-v4.1-flash-official", messages, extra_params: { custom: 1 } })
    expect(body.extra_params).toEqual({ custom: 1, thinking_enabled: true, reasoning_effort: "high" })
  })

  test("clamps the output token limit", () => {
    expect(venusWrapBody({ model: "x", messages }).max_tokens).toBe(8192)
    expect(venusWrapBody({ model: "x", messages, max_tokens: 512 }).max_tokens).toBe(512)
    expect(venusWrapBody({ model: "x", messages }, { maxOutputTokens: 1024 }).max_tokens).toBe(1024)
  })

  test("does not mutate the caller's body", () => {
    const original = { model: "glm-5.3-external", messages }
    venusWrapBody(original)
    expect(original.session_id).toBeUndefined()
    expect(original.max_tokens).toBeUndefined()
  })
})

describe("normalizeChatBody", () => {
  test("pins temperature to 1 and drops top_p while thinking", () => {
    const body = normalizeChatBody({ model: "glm-5.3", messages, temperature: 0.3, top_p: 0.9, extra_params: { thinking_enabled: true } })
    expect(body.temperature).toBe(1)
    expect(body.top_p).toBeUndefined()
  })

  test("omits temperature for claude", () => {
    const body = normalizeChatBody({ model: "claude-sonnet-4-6", messages, temperature: 0.5 })
    expect(body.temperature).toBeUndefined()
  })

  test("renames max_tokens for gpt-5 models", () => {
    const body = normalizeChatBody({ model: "gpt-5.2", messages, max_tokens: 100 })
    expect(body.max_completion_tokens).toBe(100)
    expect(body.max_tokens).toBeUndefined()
  })

  test("downgrades a forced tool_choice while thinking", () => {
    const body = normalizeChatBody({
      model: "glm-5.3",
      messages,
      tool_choice: "required",
      extra_params: { thinking_enabled: true },
    })
    expect(body.tool_choice).toBe("auto")
  })

  test("leaves a non-thinking body alone", () => {
    const body = normalizeChatBody({ model: "hy4", messages, temperature: 0.2 })
    expect(body.temperature).toBe(0.2)
  })

  test("puts cache breakpoints on claude's stable blocks", () => {
    const body = normalizeChatBody({
      model: "claude-sonnet-4-6",
      messages: [
        { role: "system", content: "be terse" },
        { role: "user", content: "hi" },
      ],
      tools: [{ type: "function", function: { name: "t", parameters: {} } }],
    })
    expect(body.messages[0].content[0].cache_control).toEqual({ type: "ephemeral" })
    expect(body.tools[0].function.cache_control).toEqual({ type: "ephemeral" })
  })

  test("cleans empty gemini messages and tool schemas", () => {
    const body = normalizeChatBody({
      model: "gemini-2.5-pro",
      messages: [{ role: "user", content: "hi" }, { role: "assistant", content: null, tool_calls: [{ id: "1" }] }],
      tools: [{ type: "function", function: { name: "t", parameters: { type: "object", additionalProperties: false, properties: { n: { type: "integer", enum: [1, 2] } } } } }],
    })
    expect(body.messages[1].content).toBeNull()
    const schema = body.tools[0].function.parameters
    expect(schema.additionalProperties).toBeUndefined()
    expect(schema.properties.n.type).toBe("string")
    expect(schema.properties.n.enum).toEqual(["1", "2"])
  })
})

describe("sanitizeSchema", () => {
  test("fills empty array items and walks nested nodes", () => {
    const schema = { type: "array", anyOf: [{ type: "object", properties: { a: { type: "string", $schema: "x" } } }] }
    sanitizeSchema(schema)
    expect(schema.items).toEqual({ type: "string" })
    expect(schema.anyOf[0].properties.a.$schema).toBeUndefined()
  })
})

describe("clampOutputTokens", () => {
  test("takes the first positive number, else 8192", () => {
    expect(clampOutputTokens(0, 10)).toBe(10)
    expect(clampOutputTokens(-5)).toBe(8192)
    expect(clampOutputTokens("20")).toBe(8192)
    expect(clampOutputTokens()).toBe(8192)
  })
})

describe("chatHeaders", () => {
  test("replaces agent credentials with the account cookie", () => {
    const headers = chatHeaders(
      { headers: { authorization: "Bearer sk-agent", cookie: "evil=1", "content-type": "application/json", "x-magpie-caller-agent": "claude" } },
      "zw.ticket=abc",
      { streaming: true, clientVersion: "0.9.25" },
    )
    expect(headers.get("authorization")).toBe("Bearer rally-proxy")
    expect(headers.get("cookie")).toBe("zw.ticket=abc")
    expect(headers.get("accept")).toBe("text/event-stream")
    expect(headers.get("channel")).toBe("desktop")
    expect(headers.get("x-client-version")).toBe("0.9.25")
    expect(headers.get("x-magpie-caller-agent")).toBeNull()
  })

  test("accepts a Headers object", () => {
    const headers = chatHeaders({ headers: new Headers({ accept: "application/json" }) }, "a=b", {})
    expect(headers.get("accept")).toBe("application/json")
  })
})

describe("isChatUrl", () => {
  test("accepts only the proxy's chat path", () => {
    expect(isChatUrl("https://workrally.qq.com/api/llmproxy/chat/completions")).toBe(true)
    expect(isChatUrl(new URL("https://workrally.qq.com/api/llmproxy/chat/completions/"))).toBe(true)
    expect(isChatUrl("https://workrally.qq.com/api/llmproxy/embeddings")).toBe(false)
    expect(isChatUrl("https://example.com/api/llmproxy/chat/completions")).toBe(false)
    expect(isChatUrl(undefined)).toBe(false)
  })
})