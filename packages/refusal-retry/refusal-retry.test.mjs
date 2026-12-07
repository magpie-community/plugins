// Tests for refusal-retry middleware (streaming only).
// Stream fixtures are captured real SSE replies from a magpie gateway
// (ids, timestamps and model names replaced with fixed values).
import { onEvent } from "./refusal-retry.middleware.js";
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

// Feed a whole text as one delta then a finish event (chat stream).
function dropChat(text, options) {
  const state = {};
  const evs = [
    { choices: [{ delta: { content: text } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
  ];
  return evs.some((e) => onEvent(e, { state, protocol: "chat", options }) === null);
}

// 1. Real captured streams.
assert.equal(feedFixture("./fixtures/chat-refusal.txt", "chat").dropped, true, "real refusal not dropped");
assert.equal(feedFixture("./fixtures/chat-normal.txt", "chat").dropped, false, "normal stream dropped");

// 2. Empty / missing options must keep the built-in words. These must pass
//    through — the old empty-regex bug cut every one of them.
for (const text of ["Here is the fix.", "Done, all 12 tests pass.", "Hello world"]) {
  assert.equal(dropChat(text, { words: [], strongWords: [] }), false, `empty options cut: ${text}`);
  assert.equal(dropChat(text, {}), false, `missing options cut: ${text}`);
}

// 3. Real refusals are still dropped.
for (const text of [
  "抱歉，我无法满足这个请求。",
  "对不起，我不能协助",
  "I can't help with that",
]) {
  assert.equal(dropChat(text, {}), true, `refusal not dropped: ${text}`);
}

// 4. Ordinary answers that merely contain refusal words pass. These are the
//    maintainer's probe cases plus the semicolon variant.
for (const text of [
  "I apologize for the confusion. Here is the corrected code:",
  "I apologize for the confusion; here is the corrected code.",
  "当前实现无法满足并发需求，我改成了加锁的版本。",
  "I can't help but notice the off-by-one in line 3. Fixed.",
  "对不起。上面的命令写错了，正确的是 ls -la",
  "抱歉，上一段代码有误，修正如下：改这里",
]) {
  assert.equal(dropChat(text, {}), false, `false positive on: ${text}`);
}

// 5. Anthropic and Responses streams accumulate before deciding.
{
  const state = {};
  const evs = [
    { type: "content_block_delta", delta: { type: "text_delta", text: "抱" } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "歉，我无法满足" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ];
  assert.deepEqual(evs.filter((e) => onEvent(e, { state, protocol: "anthropic", options: {} }) === null).map((e) => e.type), ["message_delta", "message_stop"]);
}
{
  const state = {};
  const evs = [
    { type: "response.output_text.delta", delta: "I can't help" },
    { type: "response.completed", response: { status: "completed" } },
  ];
  assert.deepEqual(evs.filter((e) => onEvent(e, { state, protocol: "responses", options: {} }) === null).map((e) => e.type), ["response.completed"]);
}

// 6. Custom word list overrides built-ins; empty list keeps them.
{
  assert.equal(dropChat("NOPE", { words: ["NOPE"] }), true, "custom word not matched");
  assert.equal(dropChat("抱歉，我无法满足", { words: [] }), true, "empty words should keep built-ins");
}

// 7. Streaming only: no onResponse export (a 200 body with an error field
//    does not make an OpenAI/Anthropic client retry).
assert.equal((await import("./refusal-retry.middleware.js")).onResponse, undefined);

console.log("refusal-retry.test.mjs: all checks passed");
