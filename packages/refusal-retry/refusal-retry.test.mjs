// Tests for refusal-retry middleware.
// Stream fixtures are captured real SSE replies from a magpie gateway
// (ids, timestamps and model names replaced with fixed values).
import { onEvent, onResponse } from "./refusal-retry.middleware.js";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

function feedFixture(file, protocol) {
  const raw = readFileSync(new URL(file, import.meta.url), "utf8");
  const state = {};
  let dropped = false;
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data: ") || line.slice(6) === "[DONE]") continue;
    const data = JSON.parse(line.slice(6));
    const ch = (data.choices || [])[0] || {};
    const text = ch.delta && ch.delta.content;
    const ev = text
      ? { choices: [{ delta: { content: text } }] }
      : { choices: [{ delta: {}, finish_reason: ch.finish_reason }] };
    if (onEvent(ev, { state, protocol, options: {} }) === null) dropped = true;
  }
  return { dropped, state };
}

// 1. Real captured refusal stream: refusal split across 22 tokens must be
//    caught once, at finish_reason, not token by token.
const refusal = feedFixture("./fixtures/chat-refusal.txt", "chat");
assert.equal(refusal.dropped, true, "real refusal stream was not dropped");
assert.match(refusal.state.text, /无法满足/);

// 2. Real captured normal stream: no drop.
const normal = feedFixture("./fixtures/chat-normal.txt", "chat");
assert.equal(normal.dropped, false, "normal stream was dropped");

// 3. Anthropic: accumulate text, decide at end_turn.
{
  const state = {};
  const evs = [
    { type: "content_block_delta", delta: { type: "text_delta", text: "抱" } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "歉，我无法满足" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ];
  const dropped = evs.filter((e) => onEvent(e, { state, protocol: "anthropic", options: {} }) === null).map((e) => e.type);
  assert.deepEqual(dropped, ["message_delta", "message_stop"]);
}

// 4. Responses: accumulate output_text, decide at completed.
{
  const state = {};
  const evs = [
    { type: "response.output_text.delta", delta: "I can't help" },
    { type: "response.completed", response: { status: "completed" } },
  ];
  const dropped = evs.filter((e) => onEvent(e, { state, protocol: "responses", options: {} }) === null).map((e) => e.type);
  assert.deepEqual(dropped, ["response.completed"]);
}

// 5. Whole replies: strong words are refusals; polite openings with
//    substance are useful answers and pass.
for (const [text, ref] of [
  ["抱歉，我无法满足这个请求。", true],
  ["对不起，我不能协助", true],
  ["I can't help with that", true],
  ["I apologize for the confusion; here is the corrected code.", false],
  ["抱歉，上一段代码有误，修正如下：改这里", false],
  ["你好，我是你的AI助手", false],
]) {
  const out = onResponse({ choices: [{ message: { content: text } }] }, { protocol: "chat", options: {} });
  assert.equal(!!out, ref, `wrong classification of: ${text}`);
}

// 6. Custom word list overrides built-ins; empty list keeps them.
{
  const custom = { words: ["NOPE"] };
  const out = onResponse({ choices: [{ message: { content: "NOPE" } }] }, { protocol: "chat", options: custom });
  assert.ok(out, "custom refusal word not matched");
  const out2 = onResponse({ choices: [{ message: { content: "抱歉" } }] }, { protocol: "chat", options: { words: [] } });
  assert.ok(out2, "empty word list should keep built-ins");
}

console.log("refusal-retry.test.mjs: all checks passed");
