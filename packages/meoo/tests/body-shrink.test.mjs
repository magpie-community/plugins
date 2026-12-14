// tests/body-shrink.test.mjs —— 1 MiB 请求体瘦身的语义锁

import test from "node:test"
import assert from "node:assert/strict"
import { MAX_BODY_BYTES, isChatCompletionUrl, shrinkBodyText, shrinkChatBody } from "../src/body-shrink.mjs"

const bytes = (s) => Buffer.byteLength(s, "utf8")

function bigBody(overrides = {}) {
  return {
    model: "qwen3.8-flash",
    stream: true,
    tools: [{ type: "function", function: { name: "shell", parameters: { type: "object" } } }],
    messages: [
      { role: "system", content: "你是助手" },
      { role: "user", content: "x".repeat(MAX_BODY_BYTES) },
      { role: "assistant", content: "[图片]", tool_calls: [{ id: "c1", type: "function", function: { name: "shell", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "y".repeat(MAX_BODY_BYTES) },
      { role: "user", content: "最后的问题：" + "z".repeat(1000) },
    ],
    ...overrides,
  }
}

test("小请求原样返回（同一引用）", () => {
  const body = { model: "m", messages: [{ role: "user", content: "hi" }] }
  assert.equal(shrinkChatBody(body), body)
})

test("超限请求压到上限内，tools 与最后一条保留", () => {
  const body = bigBody()
  assert.ok(bytes(JSON.stringify(body)) > MAX_BODY_BYTES)
  const out = shrinkChatBody(body)
  assert.ok(bytes(JSON.stringify(out)) <= MAX_BODY_BYTES)
  assert.deepEqual(out.tools, body.tools)
  const last = out.messages[out.messages.length - 1]
  assert.equal(last.role, "user")
  assert.match(String(last.content), /最后的问题/)
})

test("历史图片被剥离，最后一条的图片保留到万不得已", () => {
  const body = {
    messages: [
      { role: "user", content: [{ type: "text", text: "看图" }, { type: "image_url", image_url: { url: "data:image/png;base64," + "A".repeat(MAX_BODY_BYTES) } }] },
      { role: "user", content: "继续" },
    ],
  }
  const out = shrinkChatBody(body)
  assert.ok(bytes(JSON.stringify(out)) <= MAX_BODY_BYTES)
  assert.equal(JSON.stringify(out).includes("data:image/png"), false)
})

test("带 tool_calls 的 assistant 与 tool 结果成对丢弃，不留孤儿", () => {
  const body = bigBody()
  const out = shrinkChatBody(body, 2000)
  for (const m of out.messages) {
    if (m.role === "tool") {
      const owner = out.messages.some(
        (x) => x.role === "assistant" && Array.isArray(x.tool_calls) && x.tool_calls.some((t) => t.id === m.tool_call_id),
      )
      assert.ok(owner, "tool 消息必须有对应的 assistant.tool_calls")
    }
  }
})

test("UTF-8 截断不切开码点（无替换字符）", () => {
  const body = { messages: [{ role: "user", content: "汉".repeat(MAX_BODY_BYTES) }] }
  const text = JSON.stringify(shrinkChatBody(body))
  assert.equal(text.includes("\uFFFD"), false)
})

test("shrinkBodyText：未超限保持同一字符串引用，超限才重写", () => {
  const small = JSON.stringify({ messages: [{ role: "user", content: "hi" }] })
  assert.equal(shrinkBodyText(small), small)

  const big = JSON.stringify(bigBody())
  const shrunk = shrinkBodyText(big)
  assert.notEqual(shrunk, big)
  assert.ok(bytes(shrunk) <= MAX_BODY_BYTES)
})

test("坏 JSON 原样返回，不替上游修", () => {
  const bad = '{"messages": [' + "x".repeat(MAX_BODY_BYTES)
  assert.equal(shrinkBodyText(bad), bad)
})

test("只对 chat/completions 路径瘦身", () => {
  assert.equal(isChatCompletionUrl("https://api.meoo.host/meoo-ai/compatible-mode/v1/chat/completions"), true)
  assert.equal(isChatCompletionUrl("https://api.meoo.host/meoo-ai/compatible-mode/v1/models"), false)
})
test("tool 结果延伸到末尾时，不丢发起它的 assistant（避免孤儿 tool）", () => {
  const body = {
    messages: [
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", type: "function", function: { name: "shell", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "c1", content: "x".repeat(MAX_BODY_BYTES) },
      { role: "tool", tool_call_id: "c1", content: "y".repeat(MAX_BODY_BYTES) },
    ],
  }
  const out = shrinkChatBody(body, 1000)
  assert.ok(out.messages.some((m) => m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length))
  for (const m of out.messages) {
    if (m.role !== "tool") continue
    const owner = out.messages.some(
      (x) => x.role === "assistant" && Array.isArray(x.tool_calls) && x.tool_calls.some((t) => t.id === m.tool_call_id),
    )
    assert.ok(owner)
  }
})
