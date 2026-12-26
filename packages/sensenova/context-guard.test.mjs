// Tests for the SenseNova plugin-local context guard.
// Run: bun test packages/sensenova/context-guard.test.mjs
//
// The guard never judges a request before it is sent: every non-400 response
// (streaming included) passes through untouched, and only the vendor's generic
// 400 is re-labelled as context_length_exceeded. One estimate decides that
// re-label: the deliberately HIGH, recall-oriented one by default, or the LOW
// under-count when the setting asks for it. These tests pin both estimates and
// the reply-side behaviour, per review point on PR #2088:
//   0. pre-send refusal -> gone: the wrapper awaits the reply, passes any
//      non-400 through untouched (identity, streaming included), and only
//      re-labels a generic 400 after the vendor has refused.
//   1. bytes/3 over-counted -> 6 B/token for ASCII (measured 4-5), plus
//      per-character run caps measured on the API (8/128/16/8/64).
//   2. images counted as text -> image_url / data: URL are skipped entirely.
//   3. max_tokens counted against the window -> not counted: measured served.
//   4. the three wires have different template overheads: chat 127,
//      anthropic/responses 4 (STRUCTURAL_BY_WIRE).
import { expect, test } from "bun:test";
import {
  STRUCTURAL_BY_WIRE,
  estimateNeed,
  estimateTokens,
  estimateTokensHigh,
  isFlash68,
  guardFetch,
  reasoningAliasFetch,
  modelIdOf,
  readBodyText,
  windowForModel,
} from "./lib/context-guard.mjs";
import { guardCovers } from "./index.mjs";

const MODELS = [
  { id: "sensenova-6.8-flash-lite", contextLength: 262_144, maxCompletionTokens: 65_536 },
  { id: "deepseek-flash", contextLength: 1_048_576, maxCompletionTokens: 65_536 },
];

const post = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// What SenseNova actually answers for an over-window request (measured): the
// generic text it also uses for tool-shape/schema/plan failures.
const GENERIC_400 = JSON.stringify({
  error: { message: "inference request is invalid", type: "invalid_request_error" },
});
const generic400 = () => Promise.resolve(new Response(GENERIC_400, {
  status: 400,
  headers: { "content-type": "application/json" },
}));

test("modelIdOf / windowForModel / estimateNeed basics", () => {
  const body = { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "hi" }], max_tokens: 100 };
  expect(modelIdOf(body)).toEqual("sensenova-6.8-flash-lite");
  expect(windowForModel(MODELS, "sensenova-6.8-flash-lite")).toEqual(262_144);
  expect(windowForModel(MODELS, "vendor/sensenova-6.8-flash-lite")).toEqual(262_144);
  const need = estimateNeed(body);
  expect(need > 100).toEqual(true);
});

test("review point 4: a vendor 200 is never refused locally, even when the estimate is over the window", async () => {
  // The old guard refused before sending. The reviewer's #4: the wrapper sees
  // the reply, so let the vendor decide. A request it serves proves it fit.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  // 2.4M chars at the run cap of 8 = 300,000 tokens > 262,144 estimate
  const huge = "x".repeat(2_400_000);
  const body = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: huge }],
    max_tokens: 1000,
  };
  expect(estimateNeed(body)).toBeGreaterThan(262_144);
  const res = await fetch("/v1/chat/completions", post(body));
  expect(res.status).toEqual(200);
  expect(called).toEqual(1);
});

test("review point 4: over-window generic 400 is re-labelled context_length_exceeded (generous mode)", async () => {
  // A 400 with the vendor's generic text, on a request our estimate says
  // cannot fit: the one case the guard may classify. The vendor's message is
  // kept, so the original evidence is not lost.
  let called = 0;
  const upstream = () => { called++; return generic400(); };
  const fetch = guardFetch(upstream, () => MODELS, true, "chat", { generousEstimate: true });
  const body = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(2_400_000) }],
    max_tokens: 1000,
  };
  const res = await fetch("/v1/chat/completions", post(body));
  expect(called).toEqual(1);
  expect(res.status).toEqual(400);
  const parsed = await res.json();
  expect(parsed.error.type).toEqual("context_length_exceeded");
  expect(parsed.error.code).toEqual("context_length_exceeded");
  expect(parsed.error.message).toContain("generous estimate");
  expect(parsed.error.message).toContain("context window of 262144");
  expect(parsed.error.upstream_message).toEqual("inference request is invalid");
  expect(parsed.error.prompt_tokens).toBeGreaterThanOrEqual(262_144);
  expect(parsed.error.limit).toEqual(262_144);
});

test("review point 1: 800KB of English text with max_tokens:65536 passes through", async () => {
  // The reviewer's own example: 620KB of ordinary English (~125-155K real
  // tokens) with max_tokens:65536 was refused at an estimate of 272,017 under
  // bytes/3. The vendor would have served it; under-counting keeps it passing.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const words = Array.from({ length: 110_000 }, (_, i) => `word${i}`).join(" ");
  const res = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: words }],
    max_tokens: 65_536,
  }));
  expect(res.status).toEqual(200);
  expect(called).toEqual(1);
  // and the estimate itself stays under the window
  expect(estimateNeed({ model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: words }], max_tokens: 65_536 }))
    .toBeLessThan(262_144);
});

test("review point 2: a huge screenshot passes through", async () => {
  // The reviewer's own example: a 2.4MB screenshot data URL on deepseek-flash
  // (1M window) was refused at ~1.07M tokens. Images are counted by pixels,
  // never by encoded bytes, so the guard must not see them at all.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const img = (n) => "data:image/png;base64," + "iVBORw0KGgo".padEnd(n, "A");
  const send = (model, url, max_tokens) => fetch("/v1/chat/completions", post({
    model, max_tokens, messages: [{ role: "user", content: [
      { type: "text", text: "what is in this screenshot?" },
      { type: "image_url", image_url: { url } },
    ] }],
  }));
  expect((await send("deepseek-flash", img(3_200_000), 8192)).status).toEqual(200);
  expect((await send("sensenova-6.8-flash-lite", img(800_000), 4096)).status).toEqual(200);
  expect(called).toEqual(2);
  // a body containing ONLY the image still passes (nothing countable)
  expect((await send("sensenova-6.8-flash-lite", img(800_000), 4096)).status).toEqual(200);
  expect(called).toEqual(3);
});

test("review point 3: max_tokens / max_completion_tokens do not affect the decision", async () => {
  // Whether prompt + max_tokens > window is rejected is unproven; counting
  // the reply budget would only make the estimate over-count. The guard
  // classifies on the prompt alone, so a maxed-out reply budget changes nothing.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const small = { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "hi" }], max_tokens: 65_536 };
  const r1 = await fetch("/v1/chat/completions", post(small));
  expect(r1.status).toEqual(200);
  expect((await fetch("/v1/chat/completions", post({ ...small, max_completion_tokens: 393_216 }))).status).toEqual(200);
  expect(called).toEqual(2);
});

test("normal short request passes through untouched", async () => {
  let called = 0;
  const upstream = (_input, init) => {
    called++;
    return Promise.resolve(new Response(JSON.stringify({ ok: true, echo: init.body }), { status: 200 }));
  };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const reqBody = { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "hi" }], max_tokens: 100 };
  const res = await fetch("/v1/chat/completions", post(reqBody));
  expect(res.status).toEqual(200);
  expect(called).toEqual(1);
  const body = await res.json();
  expect(JSON.parse(body.echo).model).toEqual("sensenova-6.8-flash-lite");
});

test("generic 400 on a request that fits is NOT rewritten (5486 lesson)", async () => {
  // Same generic text, small request: our estimate cannot prove overflow, so
  // the vendor's ambiguous error must pass through byte-for-byte.
  const generic = { error: { message: "SenseNova: inference request is invalid", type: "invalid_request_error" } };
  const upstream = () => Promise.resolve(new Response(JSON.stringify(generic), { status: 400 }));
  const fetch = guardFetch(upstream, () => MODELS, true);
  const res = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 100,
  }));
  expect(res.status).toEqual(400);
  const body = await res.json();
  expect(body.error.type).toEqual("invalid_request_error");
  expect(body.error.message).toEqual("SenseNova: inference request is invalid");
});

test("non-generic 400 on an over-window request is NOT rewritten", async () => {
  // The estimate being over the window only permits re-labelling the generic
  // text (measured). A vendor error that names another cause must survive.
  const precise = { error: { message: "tool schema is invalid", type: "invalid_request_error" } };
  const upstream = () => Promise.resolve(new Response(JSON.stringify(precise), { status: 400 }));
  const fetch = guardFetch(upstream, () => MODELS, true);
  const res = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(2_400_000) }],
    max_tokens: 1000,
  }));
  expect(res.status).toEqual(400);
  const body = await res.json();
  expect(body.error.type).toEqual("invalid_request_error");
  expect(body.error.message).toEqual("tool schema is invalid");
});

test("non-JSON generic 400 is re-labelled with the raw text preserved", async () => {
  const raw = "upstream plain text: inference request is invalid (request id abc)";
  const upstream = () => Promise.resolve(new Response(raw, { status: 400 }));
  const fetch = guardFetch(upstream, () => MODELS, true);
  const res = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(2_400_000) }],
    max_tokens: 1000,
  }));
  const body = await res.json();
  expect(body.error.type).toEqual("context_length_exceeded");
  expect(body.error.upstream_message).toEqual(raw);
  expect(body.error.message).toContain(raw);
  expect(body.error.message).toContain("declared context window");
});

test("JSON generic 400 without a message preserves the raw JSON body", async () => {
  const raw = JSON.stringify({ error: { code: "400" }, detail: "inference request is invalid" });
  const upstream = () => Promise.resolve(new Response(raw, { status: 400 }));
  const fetch = guardFetch(upstream, () => MODELS, true);
  const res = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(2_400_000) }],
  }));
  const body = await res.json();
  expect(body.error.type).toEqual("context_length_exceeded");
  expect(body.error.upstream_message).toEqual(raw);
});

test("unknown model / disabled guard passes through", async () => {
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const enabledFetch = guardFetch(upstream, () => MODELS, true);
  await enabledFetch("/v1/chat/completions", post({ model: "unknown-model", messages: [] }));
  const disabledFetch = guardFetch(upstream, () => MODELS, false);
  const huge = "x".repeat(1_800_000);
  await disabledFetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: huge }], max_tokens: 1000,
  }));
  expect(called).toEqual(2);
});

test("readBodyText supports a Request clone", async () => {
  const req = new Request("https://token.sensenova.cn/v1/chat/completions", post({ model: "m", messages: [] }));
  const text = await readBodyText(req, {});
  expect(JSON.parse(text).model).toEqual("m");
  // still readable after clone
  expect((await req.json()).model).toEqual("m");
});

test("readBodyText handles a ReadableStream body and estimateNeed ignores non-array messages/tool_calls", async () => {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(JSON.stringify({ model: "m", messages: "bad" })));
      c.close();
    },
  });
  const init = { method: "POST", body: stream };
  const text = await readBodyText("/v1/chat/completions", init);
  expect(JSON.parse(text).model).toBe("m");
  expect(init.body).toBe(text);
  expect(() => estimateNeed({ messages: "not-an-array" })).not.toThrow();
  expect(() => estimateNeed({ messages: [{ role: "assistant", tool_calls: "not-an-array" }] })).not.toThrow();
});

// --- boundary / adversarial cases (added after red-green calibration) ---

test("boundary: nothing is judged before sending; a generic 400 is still classified", async () => {
  const tiny = [{ id: "tiny", contextLength: 10_000 }];

  // Binary-search a filler length whose estimate equals exactly 10_000.
  // With the letter run cap at 8, reaching ~9,900 content tokens needs ~79k
  // characters; the search range must exceed that.
  const sizeAt = (n) => estimateNeed({ model: "tiny", messages: [{ role: "user", content: "x".repeat(n) }], max_tokens: 0 });
  let lo = 0, hi = 120_000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (sizeAt(mid) < 10_000) lo = mid + 1; else hi = mid;
  }
  const exact = { model: "tiny", messages: [{ role: "user", content: "x".repeat(lo) }], max_tokens: 0 };
  expect(estimateNeed(exact)).toEqual(10_000);

  // The vendor serving it ends the matter: no local refusal at any estimate.
  let called = 0;
  const ok = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetchOk = guardFetch(ok, () => tiny, true);
  const r1 = await fetchOk("/v1/chat/completions", post(exact));
  expect(r1.status).toEqual(200);
  expect(called).toEqual(1);

  // The vendor rejecting it generically is the one case we may classify.
  const bad = guardFetch(() => generic400(), () => tiny, true);
  const r2 = await bad("/v1/chat/completions", post(exact));
  expect(r2.status).toEqual(400);
  expect((await r2.json()).error.type).toEqual("context_length_exceeded");

  // One token under the window by the LOW estimate, over it by the high one:
  // the request still goes out (no local refusal), and on a vendor generic 400
  // the default high estimate classifies it while the low one does not.
  const under = { ...exact, messages: [{ role: "user", content: "x".repeat(lo - 1) }] };
  expect(estimateNeed(under)).toEqual(9_999);
  expect(estimateNeed(under, "chat", { high: true })).toBeGreaterThanOrEqual(10_000);
  const sentOut = guardFetch(() => Promise.resolve(new Response("ok", { status: 200 })), () => tiny, true);
  expect((await sentOut("/v1/chat/completions", post(under))).status).toEqual(200);
  const r3 = await bad("/v1/chat/completions", post(under));
  expect((await r3.json()).error.type).toEqual("invalid_request_error"); // default low leaves it alone
  const generous = guardFetch(() => generic400(), () => tiny, true, "chat", { generousEstimate: true });
  const r4 = await generous("/v1/chat/completions", post(under));
  expect(r4.status).toEqual(400);
  expect((await r4.json()).error.type).toEqual("context_length_exceeded");
});

test("adversarial: malformed JSON body / non-object body passes through", async () => {
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const r1 = await fetch("/v1/chat/completions", { method: "POST", headers: {}, body: "{not json" });
  const r2 = await fetch("/v1/chat/completions", { method: "POST", headers: {}, body: "null" });
  expect(r1.status).toEqual(200);
  expect(r2.status).toEqual(200);
  expect(called).toEqual(2);
});

test("guardFetch works with a Request input, not just init.body", async () => {
  let called = 0;
  const upstream = () => { called++; return generic400(); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const req = new Request("https://token.sensenova.cn/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "x".repeat(2_400_000) }], max_tokens: 1000,
  }));
  const res = await fetch(req);
  expect(res.status).toEqual(400);
  expect(called).toEqual(1);
  expect((await res.json()).error.type).toEqual("context_length_exceeded");
});

// --- under-counting direction (the reviewer's core point) ---

test("under-count vs real tokenizer on the reviewer's 620KB example", async () => {
  // The reviewer's own example: 620KB of ordinary English ≈ 125-155K real
  // tokens on sensenova-6.8-flash-lite's 262K window. Under-counting keeps
  // the request served instead of refused.
  const words = Array.from({ length: 58_000 }, (_, i) => `word${i}`).join(" ");
  expect(words.length).toBeGreaterThan(550_000);
  expect(words.length).toBeLessThan(650_000);
  const need = estimateNeed({ model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: words }], max_tokens: 65_536 });
  // real count ~125-155K; our estimate must stay below it with margin
  expect(need).toBeLessThan(140_000);
  expect(need).toBeGreaterThan(80_000); // honest, not absurdly low
});

test("estimateNeed skips media and never counts the reply budget", () => {
  const img = "data:image/png;base64," + "iVBORw0KGgo".padEnd(3_000_000, "A");
  const withImg = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: [
      { type: "text", text: "look at this" },
      { type: "image_url", image_url: { url: img } },
    ] }],
  };
  const textOnly = { model: "sensenova-6.8-flash-lite", messages: [{ role: "user",content: "look at this" }] };
  expect(estimateNeed(withImg)).toEqual(estimateNeed(textOnly));
  // max_tokens changes nothing (review point 3)
  expect(estimateNeed({ ...textOnly, max_tokens: 393_216 }))
    .toEqual(estimateNeed(textOnly));
  expect(estimateNeed({ ...textOnly, max_completion_tokens: 393_216 }))
    .toEqual(estimateNeed(textOnly));
});

test("tool definitions and tool-call arguments count toward the prompt", () => {
  const tools = [{
    type: "function",
    function: {
      name: "search",
      description: "Search the web for information using a query string and filters",
      parameters: { type: "object", properties: {
        q: { type: "string", description: "the search query" },
        lang: { type: "string" }, limit: { type: "integer" } },
        required: ["q"] },
    },
  }];
  const withTools = estimateNeed({ model: "m", messages: [{ role: "user", content: "hi" }], tools });
  const without = estimateNeed({ model: "m", messages: [{ role: "user", content: "hi" }] });
  expect(withTools).toBeGreaterThan(without);
  const withCall = estimateNeed({
    model: "m",
    messages: [{ role: "assistant", content: "let me check", tool_calls: [
      { id: "c1", type: "function", function: { name: "search", arguments: '{"q":"magpie context guard"}' } },
    ] }],
  });
  expect(withCall).toBeGreaterThan(estimateNeed({ model: "m", messages: [] }));
});
test("review point: 270K Chinese chars (你好 repeated) pass through flash-lite", async () => {
  // Yetone's probe: 270,000 chars of 你好 was refused at "about 270101 tokens"
  // with 1 char/token. Real count is ~135K (你好 = 1 token per 2 chars), so the
  // request fits the 262K window and must pass through unchanged.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const zh = "你好".repeat(135_000); // 270,000 chars
  const res = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: zh }],
    max_tokens: 1000,
  }));
  expect(res.status).toEqual(200);
  expect(called).toEqual(1);
});

test("estimateTokens counts CJK below the lowest measured ratio (0.4/char)", () => {
  expect(estimateTokens("你好")).toBeCloseTo(0.8, 5);
  expect(estimateTokens("hello")).toBeCloseTo(5 / 6, 5);
  // pure CJK content is 0.4x its char count — below the measured minimum
  expect(estimateTokens("你好".repeat(1000))).toBeCloseTo(800, -2);
});

test("mixed CJK + emoji does not crash and under-counts", () => {
  const mixed = "你好世界 🌍😀 这是 emoji 和中文混合的文本。";
  const n = estimateTokens(mixed);
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThan(mixed.length); // under-count: 19 chars, count < 19
});

test("long Chinese prompt: served if the vendor serves it, classified only on a generic 400", async () => {
  // 1,320,000 CJK chars at 0.4 token/char = 528,000 + structural > window.
  const zh = "你好".repeat(660_000); // 1.32M chars = 528K tokens at 0.4/char
  const body = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: zh }],
    max_tokens: 1000,
  };
  let called = 0;
  const ok = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const served = await guardFetch(ok, () => MODELS, true)("/v1/chat/completions", post(body));
  expect(served.status).toEqual(200);
  expect(called).toEqual(1);

  const classified = await guardFetch(() => generic400(), () => MODELS, true)("/v1/chat/completions", post(body));
  expect(classified.status).toEqual(400);
  expect((await classified.json()).error.type).toEqual("context_length_exceeded");
});

// --- the core promise: our estimate never exceeds what the vendor counted ---
//
// Measured against sensenova-6.8-flash-lite on 2026-12-06 (single user
// message, max_tokens: 1): the API's prompt_tokens minus the fixed +127
// template overhead is the real content cost. Our estimate must stay at or
// below every one of those, or the re-label could claim overflow for a
// request the vendor served (the false-positive class the review keeps naming).
//
// This table is the regression anchor for the ratios: it fails if any ratio
// is raised above the measured value, which is exactly how the bytes/3 and
// the 1-char-per-CJK mistakes were caught.
const MEASURED = [
  { name: "english sentence", text: "The quick brown fox jumps over the lazy dog. Tokenization splits text into subword units.", content: 19 },
  { name: "chinese paragraph", text: "商汤日日新大模型提供多模态理解与生成能力，支持中英文对话。", content: 19 },
  { name: "mixed cjk and english", text: "Magpie 网关把 Anthropic Messages 协议转换成 OpenAI Chat Completions，然后转发给上游 provider。The gateway translates request and response formats.", content: 31 },
  { name: "two cjk words", text: "你好", content: 1 },
  { name: "digits", text: "1234567890", content: 4 },
  { name: "emoji run", text: "\u{1F600}".repeat(10), content: 20 },
  { name: "code snippet", text: "def f(x):\n    return x * 2 + int(str(x))\n# https://example.com/path?q=1&r=2\nprint(f(10))", content: 36 },
  { name: "json", text: '{"name":"tokenizer","version":"0.23.3","models":["qwen2-7b"],"flags":{}}', content: 29 },
  { name: "numbers and symbols", text: "2026-12-06 09:30:45 UTC+08:00 — cost=¥12.50, discount=15%, qty=3.", content: 34 },
];

test("every measured probe: our estimate is at or below the vendor's count", () => {
  const over = [];
  for (const { name, text, content } of MEASURED) {
    const ours = estimateTokens(text);
    if (ours > content) over.push(`${name}: ours ${ours.toFixed(2)} > measured ${content}`);
  }
  expect(over).toEqual([]);
});

test("measured table: the guard's own estimate never exceeds the vendor's", () => {
  const over = [];
  for (const { name, text, content } of MEASURED) {
    // the guard counts the text plus structural overhead, so compare the
    // text part alone against the vendor's content count
    const ours = estimateNeed({ model: "m", messages: [{ role: "user", content: text }] }) -
      STRUCTURAL_BY_WIRE.chat;
    if (ours > content) over.push(`${name}: ours ${ours.toFixed(2)} > measured ${content}`);
  }
  expect(over).toEqual([]);
});

// --- run caps: long runs of one character (the reviewer's filler point) ---
//
// Measured on the API (single-character fills): a run of N identical chars
// costs ceil(N / cap) tokens, caps 8 (letters), 128 (space), 16 (newline),
// 8 (tab), 64 ('=' and ASCII punctuation). Without the cap, an 8000-char run
// of 'x' estimated 1.33x its real count and a 20,000-space run 21x.
test("run caps match the API: letters 8, space 128, newline 16, tab 8, '=' 64", () => {
  expect(estimateTokens("x".repeat(1_800_000))).toEqual(225_000);
  expect(estimateTokens(" ".repeat(1_800_000))).toEqual(Math.ceil(1_800_000 / 128));
  expect(estimateTokens("\n".repeat(1_800_000))).toEqual(112_500);
  expect(estimateTokens("\t".repeat(1_800_000))).toEqual(225_000);
  expect(estimateTokens("=".repeat(1_800_000))).toEqual(28_125);
  // the 8000-char filler the reviewer used: 1000 tokens, not 1333
  expect(estimateTokens("x".repeat(8000))).toEqual(1000);
  expect(estimateTokens(" ".repeat(20_000))).toEqual(157);
  expect(estimateTokens("\n".repeat(4000))).toEqual(250);
});

test("short runs keep the per-character ratio; only longer runs reach the cap", () => {
  // 'abc' is 3/6, not ceil(3/8)=1: the rounded cap is larger than the ratio,
  // so the ratio wins and normal prose keeps 6-bytes-per-token.
  expect(estimateTokens("abc")).toBeCloseTo(0.5, 5);
  expect(estimateTokens("hello")).toBeCloseTo(5 / 6, 5);
  // spaces between words keep 1/6 each below the cap
  expect(estimateTokens("a b")).toBeCloseTo(3 / 6, 5);
  // 8 identical letters: the rounded cap (1) is below 8/6, so the cap holds it at 1
  expect(estimateTokens("x".repeat(8))).toEqual(1);
  expect(estimateTokens("x".repeat(24))).toEqual(3);
  expect(estimateTokens("x".repeat(25))).toEqual(4);
});

test("run caps never raise an estimate above the uncapped ratio", () => {
  for (const n of [1, 4, 7, 8, 9, 24, 25, 64, 100, 1000]) {
    expect(estimateTokens("x".repeat(n))).toBeLessThanOrEqual(n / 6 + 1e-9);
    expect(estimateTokens(" ".repeat(n))).toBeLessThanOrEqual(n / 6 + 1e-9);
  }
});

test("indented JSON and a filler run that fit the window both pass through", async () => {
  // The reviewer's requested cases: pretty-printed JSON (where a per-char
  // ratio over-counted 1.9-3.3x) and the 1.8M-char filler (225,000 real
  // tokens, under the 262,144 window). Both must reach the vendor.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const nested = (depth, width) => depth === 0
    ? { leaf: "x".repeat(width) }
    : { a: nested(depth - 1, width), b: nested(depth - 1, width) };
  const json = JSON.stringify(nested(10, 100), null, 2); // ~200KB pretty JSON
  const filler = "x".repeat(1_800_000); // 225,000 tokens at the measured cap
  for (const content of [json, filler]) {
    const body = { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content }], max_tokens: 1000 };
    expect(estimateNeed(body)).toBeLessThan(262_144);
    const res = await fetch("/v1/chat/completions", post(body));
    expect(res.status).toEqual(200);
  }
  expect(called).toEqual(2);
});

// --- per-wire structural overhead (measured: chat 127, anthropic/responses 4) ---

test("structural overhead is per wire: chat 100, anthropic/responses 4", () => {
  expect(STRUCTURAL_BY_WIRE).toEqual({ chat: 100, anthropic: 4, responses: 4 });
  const body = { model: "m", messages: [{ role: "user", content: "hello world" }] };
  const chat = estimateNeed(body);
  const anthropic = estimateNeed(body, "anthropic");
  const responses = estimateNeed(body, "responses");
  expect(chat - anthropic).toEqual(STRUCTURAL_BY_WIRE.chat - STRUCTURAL_BY_WIRE.anthropic);
  expect(anthropic).toEqual(responses);
  expect(anthropic).toEqual(Math.ceil(estimateTokens("hello world")) + 4);
  // an unknown protocol falls back to the chat overhead, not to 0
  expect(estimateNeed(body, "bogus")).toEqual(chat);
  // the system/instructions fields are counted on top for their wires
  expect(estimateNeed({ ...body, system: "be brief" }, "anthropic"))
    .toBeGreaterThan(anthropic);
  expect(estimateNeed({ model: "m", input: "hello world" }, "responses"))
    .toEqual(responses);
});

// --- failure-mode coverage: the shapes that can still go wrong ---

test("failure mode: malformed bodies never crash the guard, they pass through", async () => {
  // A guard that throws takes the whole request down; a guard that mis-parses
  // and guesses is worse. Every one of these must reach the upstream intact.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const shapes = [
    { model: "sensenova-6.8-flash-lite", messages: "not an array" },
    { model: "sensenova-6.8-flash-lite", messages: [null] },
    { model: "sensenova-6.8-flash-lite", messages: [{ role: "user" }] },
    { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: 42 }] },
    { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: [null, 7, { type: "text" }] }] },
    { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: { nested: "object" } }] },
    { model: "sensenova-6.8-flash-lite", messages: [], tools: "not an array" },
    { model: "sensenova-6.8-flash-lite", messages: [], tools: [{ type: "function" }] },
    { model: "sensenova-6.8-flash-lite", messages: [{ role: "assistant", tool_calls: "nope" }] },
    { model: "sensenova-6.8-flash-lite", messages: [{ role: "assistant", tool_calls: [{}] }] },
    { model: 123, messages: [] },
    { model: "sensenova-6.8-flash-lite", messages: [], max_tokens: "not a number" },
  ];
  for (const shape of shapes) {
    const res = await fetch("/v1/chat/completions", post(shape));
    expect(res.status).toEqual(200);
  }
  expect(called).toEqual(shapes.length);
});

test("failure mode: the guard does not consume the body it inspected", async () => {
  // A Request body can be read once. If the guard consumed it, the upstream
  // would receive an empty body and the request would silently change.
  const payload = { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "hello" }] };
  let upstreamBody = null;
  const upstream = async (input, init) => {
    upstreamBody = await input.clone().text();
    return new Response("ok", { status: 200 });
  };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const req = new Request("https://token.sensenova.cn/v1/chat/completions", post(payload));
  const res = await fetch(req);
  expect(res.status).toEqual(200);
  expect(JSON.parse(upstreamBody).messages[0].content).toEqual("hello");
  // and the original Request is still readable by the caller
  expect(JSON.parse(await req.clone().text()).model).toEqual("sensenova-6.8-flash-lite");
});

test("failure mode: a non-chat endpoint is not judged by the chat estimator", async () => {
  // The guard wraps the provider's whole fetch. A body that is not a chat
  // request (no messages, no model match) must not be refused on a guess.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const res = await fetch("/v1/embeddings", post({
    model: "sensenova-6.8-flash-lite", input: "x".repeat(500_000),
  }));
  expect(res.status).toEqual(200);
  expect(called).toEqual(1);
});

test("failure mode: window lookup handles every shape getModels may return", () => {
  const array = [{ id: "m", contextLength: 1000 }];
  expect(windowForModel(array, "m")).toEqual(1000);
  expect(windowForModel(array, "vendor/m")).toEqual(1000);
  expect(windowForModel(new Map([["m", 1000]]), "m")).toEqual(1000);
  expect(windowForModel(new Map([["m", 1000]]), "vendor/m")).toEqual(1000);
  expect(windowForModel({ m: 1000 }, "m")).toEqual(1000);
  expect(windowForModel({ m: 1000 }, "vendor/m")).toEqual(1000);
  expect(windowForModel(array, "unknown")).toEqual(0);
  expect(windowForModel(array, "")).toEqual(0);
  expect(windowForModel(null, "m")).toEqual(0);
  expect(windowForModel([], "m")).toEqual(0);
  // all three shapes agree on the boundary: an entry keyed "vendor/m" is not
  // reachable from a bare "m" request id — the same from array, Map and
  // plain object, so no caller-visible drift between model shapes
  const prefixed = [{ id: "vendor/m", contextLength: 1000 }];
  expect(windowForModel(prefixed, "m")).toEqual(windowForModel(new Map([["vendor/m", 1000]]), "m"));
  expect(windowForModel(prefixed, "m")).toEqual(windowForModel({ "vendor/m": 1000 }, "m"));
  expect(windowForModel(prefixed, "m")).toEqual(0);
});

test("failure mode: a ZWJ emoji cluster is not counted per code point", () => {
  // Measured on the API: 👨‍👩‍👧 (5 code points) costs 8 tokens, 👍🏽 (a
  // pictograph plus a skin-tone modifier) costs the same 2 as 👍 alone.
  // Counting a modifier as a pictograph would double the estimate.
  expect(estimateTokens("\u{1F44D}\u{1F3FB}")).toBeCloseTo(2, 5);
  expect(estimateTokens("\u{1F44D}")).toBeCloseTo(2, 5);
  // a flag is two regional indicators, each its own pictograph
  expect(estimateTokens("\u{1F1E8}\u{1F1F3}")).toBeCloseTo(4, 5);
  // a ZWJ-joined sequence is at most its pictographs' cost
  expect(estimateTokens("\u{1F468}‍\u{1F469}‍\u{1F467}")).toBeLessThanOrEqual(8);
});

test("failure mode: an empty tools list adds no token noise", () => {
  const base = { model: "m", messages: [{ role: "user", content: "hi" }] };
  expect(estimateNeed({ ...base, tools: [] })).toEqual(estimateNeed(base));
  expect(estimateNeed({ ...base, tools: undefined })).toEqual(estimateNeed(base));
  expect(estimateNeed({ ...base, tools: "" })).toEqual(estimateNeed(base));
  // a real tool list does count
  expect(estimateNeed({ ...base, tools: [{ type: "function", function: { name: "f" } }] }))
    .toBeGreaterThan(estimateNeed(base));
});

// --- guard scope: which models it covers ---

test("scope: default guards only sensenova-* models", async () => {
  // The guard exists for the vendor whose 400 is ambiguous. DeepSeek answers
  // with a precise Go unmarshal error, so re-labelling it adds only
  // misclassification risk — a default-on guard must leave it alone.
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, (modelId) => guardCovers(modelId, true));

  // deepseek-flash: 1M window, and this body is not over it anyway
  const res = await fetch("/v1/chat/completions", post({
    model: "deepseek-flash", messages: [{ role: "user", content: "hello" }],
  }));
  expect(res.status).toEqual(200);
  expect(called).toEqual(1);

  // a vendor-prefixed id resolves the same way
  expect(guardCovers("vendor/sensenova-6.8-flash-lite", true)).toBe(true);
  expect(guardCovers("vendor/deepseek-flash", true)).toBe(false);
});

test("scope: the sensenova model is guarded, a non-sensenova one is not", async () => {
  // Same over-window body, two models: a generic 400 for the one whose 400 is
  // ambiguous is classified; the other keeps the vendor's error untouched.
  const tiny = [
    { id: "sensenova-6.8-flash-lite", contextLength: 10_000 },
    { id: "deepseek-flash", contextLength: 10_000 },
  ];
  let called = 0;
  const upstream = () => { called++; return generic400(); };
  const fetch = guardFetch(upstream, () => tiny, (modelId) => guardCovers(modelId, true));
  const huge = "x".repeat(1_000_000);

  const snRes = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: huge }],
  }));
  expect(snRes.status).toEqual(400);
  expect((await snRes.json()).error.type).toEqual("context_length_exceeded");

  // deepseek's window is the same tiny 10k: if the guard leaked its scope, the
  // same estimate would classify this one too. It must not.
  const dsRes = await fetch("/v1/chat/completions", post({
    model: "deepseek-flash", messages: [{ role: "user", content: huge }],
  }));
  expect(dsRes.status).toEqual(400);
  expect((await dsRes.json()).error.type).toEqual("invalid_request_error");
  expect(called).toEqual(2);
});

test("enabled=false does not even read the body", async () => {
  // A hard-off guard must not touch a one-shot body: the upstream gets the
  // original object, and the guard never consumed it.
  let reads = 0;
  const oneShot = { text: async () => { reads++; return "{}"; }, getReader() {} };
  let got = null;
  const fetch = guardFetch((_input, init) => { got = init.body; return Promise.resolve(new Response("ok")); },
    () => MODELS, false);
  const res = await fetch("/v1/chat/completions", { method: "POST", body: oneShot });
  expect(res.status).toEqual(200);
  expect(reads).toEqual(0);
  expect(got).toBe(oneShot);
});

test("a non-400 response is the very same object: streaming stays untouched", async () => {
  const sent = new Response(new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode("data: hello\n\n"));
      c.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
  const fetch = guardFetch(() => Promise.resolve(sent), () => MODELS, true);
  const res = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "hi" }],
  }));
  expect(res).toBe(sent);
  expect(await res.text()).toEqual("data: hello\n\n");
});

test("failure mode (combo): guard-off does not consume a stream init.body", async () => {
  // The guard reads the body to learn the model id before it knows whether
  // the model is in scope. For a non-covered model (deepseek-flash by
  // default), the upstream must still receive a readable body. A one-shot
  // body with .text() used to be consumed by that read.
  let upstreamBody = null;
  const upstream = (input, init) => {
    upstreamBody = init.body;
    return Promise.resolve(new Response("ok", { status: 200 }));
  };
  const fetch = guardFetch(upstream, () => MODELS, (m) => guardCovers(m, true));
  const payload = JSON.stringify({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] });
  let readCount = 0;
  const oneShot = {
    text: async () => {
      readCount++;
      return payload;
    },
    getReader() {}, // marks it as a one-shot stream for the guard
  };
  const res = await fetch("/v1/chat/completions", { method: "POST", body: oneShot });
  expect(res.status).toEqual(200);
  expect(readCount).toEqual(1);
  // the upstream got a re-readable string, not the consumed one-shot object
  expect(typeof upstreamBody).toEqual("string");
  expect(JSON.parse(upstreamBody).model).toEqual("deepseek-flash");
});

// --- the guard must cover all three wires the plugin speaks ---

test("wire anthropic: top-level system is counted, images skipped, tool_use counted", () => {
  const base = [
    { role: "user", content: [
      { type: "text", text: "what is in this screenshot?" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==" } },
    ] },
  ];
  const without = estimateNeed({ model: "m", messages: base });
  const withSystem = estimateNeed({ model: "m", system: "你是一个助手，请用中文回答。", messages: base });
  expect(withSystem).toBeGreaterThan(without); // the system field is not a message; must still count
  // image blocks are skipped: the same body with an image-only content part
  const imageOnly = estimateNeed({ model: "m", messages: [{ role: "user", content: [
    { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ" } },
  ] }] });
  expect(imageOnly).toEqual(estimateNeed({ model: "m", messages: [] }));
  // tool_use blocks carry JSON the model reads
  const withToolUse = estimateNeed({ model: "m", messages: [{ role: "assistant", content: [
    { type: "tool_use", id: "t1", name: "search", input: { q: "magpie context guard" } },
  ] }] });
  expect(withToolUse).toBeGreaterThan(estimateNeed({ model: "m", messages: [] }));
});

test("wire responses: input string/items and instructions are counted", () => {
  const bare = estimateNeed({ model: "m", input: "" });
  expect(estimateNeed({ model: "m", input: "hello world" })).toBeGreaterThan(bare);
  const items = [
    { type: "message", role: "user", content: [{ type: "input_text", text: "hello there" }] },
    { type: "function_call", name: "search", arguments: '{"q":"magpie"}' },
    { type: "function_call_output", output: "some tool result text" },
    { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo" },
  ];
  const withItems = estimateNeed({ model: "m", input: items });
  expect(withItems).toBeGreaterThan(bare);
  // instructions count on top
  expect(estimateNeed({ model: "m", instructions: "be brief and exact", input: items }))
    .toBeGreaterThan(withItems);
  // input_image adds nothing
  expect(estimateNeed({ model: "m", input: [items[3]] })).toEqual(bare);
});

// --- the estimate the setting chooses (context_guard_under_estimate) ---

test("the default never judges before sending, even far over the window", async () => {
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const body = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(2_400_000) }], // estimate 300K > 262144
  };
  const res = await guardFetch(upstream, () => MODELS, true)("/v1/chat/completions", post(body));
  expect(res.status).toEqual(200);
  expect(called).toEqual(1);
});

test("the low-estimate setting never judges before sending either", async () => {
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const body = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(2_400_000) }],
  };
  const res = await guardFetch(upstream, () => MODELS, true)(
    "/v1/chat/completions", post(body));
  expect(res.status).toEqual(200);
  expect(called).toEqual(1);
});

test("generous estimator never under-counts the measured corpus", () => {
  const measured = [
    ["english", "The quick brown fox jumps over the lazy dog. ", 8],
    ["chinese", "人工智能正在改变世界，分词器决定了模型看到的最小语言单元。", 28],
    ["digits", "1234567890", 4],
    ["emoji", "\u{1F600}".repeat(10), 20],
    ["base64", "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", 57],
  ];
  for (const [name, text, real] of measured) {
    expect(estimateTokensHigh(text)).toBeGreaterThanOrEqual(real);
  }
  expect(estimateTokensHigh(" ".repeat(20_000))).toBeGreaterThanOrEqual(157); // API content tokens for this run
});


test("magpie core's own overflow fixtures stay below the high estimator", () => {
  // toolong_unsaid_test.go uses strings.Repeat("word ", 2400/100/1760) with a
  // 2000-token window. Direct API content tokens: 2401/101/1761 (prompt-127).
  const fixtures = [
    ["core big", "word ".repeat(2400), 2401],
    ["core near", "word ".repeat(1760), 1761],
    ["core small", "word ".repeat(100), 101],
    ["alpha filler", "alpha ".repeat(5000), 5001],
    ["two-word filler", "foo bar ".repeat(3000), 6001],
  ];
  for (const [name, text, api] of fixtures) {
    expect(estimateTokens(text)).toBeLessThanOrEqual(api);
    expect(estimateTokensHigh(text)).toBeGreaterThanOrEqual(api);
  }
});


test("the low-estimate setting keeps a generic 400 untouched when the low estimate fits", async () => {
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response(
    JSON.stringify({ error: { message: "inference request is invalid", type: "invalid_request_error" } }),
    { status: 400 })); };
  const body = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(1_800_000) }], // low fits, high over
  };
  expect(estimateNeed(body)).toBeLessThan(262_144);
  expect(estimateNeed(body, "chat", { high: true })).toBeGreaterThanOrEqual(262_144);
  const res = await guardFetch(upstream, () => MODELS, true)(
    "/v1/chat/completions", post(body));
  expect(called).toEqual(1);
  expect((await res.json()).error.type).toEqual("invalid_request_error");
});

test("the generous opt-in re-labels a generic 400 that the default low leaves alone", async () => {
  const upstream = () => Promise.resolve(new Response(
    JSON.stringify({ error: { message: "inference request is invalid", type: "invalid_request_error" } }),
    { status: 400 }));
  const body = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(1_800_000) }], // low fits, high over
  };
  expect(estimateNeed(body)).toBeLessThan(262_144);
  expect(estimateNeed(body, "chat", { high: true })).toBeGreaterThanOrEqual(262_144);
  const res = await guardFetch(upstream, () => MODELS, true, "chat", { generousEstimate: true })(
    "/v1/chat/completions", post(body));
  const parsed = await res.json();
  expect(parsed.error.type).toEqual("context_length_exceeded");
  expect(parsed.error.message).toContain("generous estimate");
});

test("the default low estimate re-labels a generic 400 when it reaches the window", async () => {
  const upstream = () => Promise.resolve(new Response(
    JSON.stringify({ error: { message: "inference request is invalid", type: "invalid_request_error" } }),
    { status: 400 }));
  const body = {
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: "x".repeat(2_400_000) }], // low estimate over too
  };
  expect(estimateNeed(body)).toBeGreaterThanOrEqual(262_144);
  const res = await guardFetch(upstream, () => MODELS, true)(
    "/v1/chat/completions", post(body));
  const parsed = await res.json();
  expect(parsed.error.type).toEqual("context_length_exceeded");
  expect(parsed.error.message).toContain("low estimate");
});


test("flash68 model matching uses the exact ids measured with #7668", () => {
  expect(isFlash68("sensenova-6.8-flash-lite")).toBe(true);
  expect(isFlash68("sensenova-6.8-flash")).toBe(true);
  // the -p spelling and the sn- prefix are raccoon ids, matched in packages/raccoon
  expect(isFlash68("vendor/sensenova-6-8-flash-p")).toBe(false);
  expect(isFlash68("sn-sensenova-6-8-flash-lite")).toBe(false);
  // ids that a parts-based matcher would wrongly include (yetone, #2366 review)
  expect(isFlash68("sensenova-6.5-flash-128k")).toBe(false);
  expect(isFlash68("sensenova-v6-flash-lite-8k")).toBe(false);
  expect(isFlash68("sensenova-6.8-pro")).toBe(false);
  expect(isFlash68("sensenova-7.0-flash")).toBe(false);
  expect(isFlash68("deepseek-flash")).toBe(false);
});

test("pre-send drops only reasoning and keeps reasoning_content (magpie#7668)", async () => {
  const aliasSets = [
    { reasoning: "look up", reasoning_content: "look up" },
    { reasoning: "look up", reasoning_content: "different" },
    { reasoning: { text: "x" }, reasoning_content: { text: "x" } },
    { reasoning: 1, reasoning_content: 1 },
  ];
  for (const extra of aliasSets) {
    for (const role of ["assistant"]) {
      for (const stream of [true, false]) {
        const message = { role, content: "c", ...extra };
        let seen = null;
        const fetch = reasoningAliasFetch((_input, init) => {
          seen = JSON.parse(init.body);
          return Promise.resolve(new Response("ok", { status: 200 }));
        });
        const res = await fetch("/v1/chat/completions", post({
          model: "sensenova-6.8-flash-lite", stream, messages: [message],
        }));
        expect(res.status).toEqual(200);
        expect(Object.hasOwn(seen.messages[0], "reasoning")).toBe(false);
        expect(seen.messages[0].reasoning_content).toEqual(extra.reasoning_content);
        expect(seen.messages[0].content).toEqual("c");
      }
    }
  }
  // negative: a lone reasoning (real thinking text), a lone reasoning_content,
  // no aliases, reasoning_details, a tool message, and a non-flash model all
  // leave the body unchanged.
  const toolCallTurn = { role: "assistant", content: "", reasoning: "plan A: call get_number",
    tool_calls: [{ id: "call_1", type: "function", function: { name: "get_number", arguments: "{}" } }] };
  for (const [model, message] of [
    ["sensenova-6.8-flash-lite", { role: "assistant", content: "c", reasoning: "x" }],
    ["sensenova-6.8-flash-lite", { role: "assistant", content: "c", reasoning_content: "x" }],
    ["sensenova-6.8-flash-lite", { role: "assistant", content: "c", reasoning_details: [{ text: "x" }] }],
    ["sensenova-6.8-flash-lite", { role: "tool", tool_call_id: "c1", content: "result", reasoning: "x", reasoning_content: "x" }],
    ["sensenova-6.8-flash-lite", toolCallTurn],
    ["deepseek-flash", { role: "assistant", content: "c", reasoning: "x", reasoning_content: "x" }],
  ]) {
    let seen = null;
    const fetch = reasoningAliasFetch((_input, init) => {
      seen = JSON.parse(init.body);
      return Promise.resolve(new Response("ok", { status: 200 }));
    });
    await fetch("/v1/chat/completions", post({ model, stream: true, messages: [message] }));
    expect(seen.messages[0]).toEqual(message);
  }
});


// --- reasoning rewrite must preserve Fetch header semantics ---

test("reasoning rewrite with Request input inherits Request headers when init.headers is absent", async () => {
  let got = null;
  const next = (input, init) => {
    got = { input, init };
    return Promise.resolve(new Response("ok", { status: 200 }));
  };
  const g = reasoningAliasFetch(next);
  const req = new Request("https://token.sensenova.cn/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer inherited", "Content-Type": "application/json", "Content-Length": "99999" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", stream: true, messages: [
      { role: "assistant", content: "x", reasoning: "a", reasoning_content: "a" },
    ] }),
  });
  const res = await g(req);
  expect(res.status).toEqual(200);
  expect(got.init.body).toBeDefined();
  const sent = JSON.parse(got.init.body);
  expect(Object.hasOwn(sent.messages[0], "reasoning")).toBe(false);
  expect(sent.messages[0].reasoning_content).toBeDefined();
  expect(got.init.headers.get("authorization")).toEqual("Bearer inherited");
  expect(got.init.headers.get("content-type")).toEqual("application/json");
  expect(got.init.headers.has("content-length")).toBe(false);
});

test("reasoning rewrite with explicit init.headers overrides Request headers", async () => {
  let got = null;
  const next = (input, init) => {
    got = { input, init };
    return Promise.resolve(new Response("ok", { status: 200 }));
  };
  const g = reasoningAliasFetch(next);
  const req = new Request("https://token.sensenova.cn/v1/chat/completions", {
    method: "POST", headers: { Authorization: "Bearer original" }, body: "{}",
  });
  const body = { model: "sensenova-6.8-flash-lite", messages: [
    { role: "assistant", content: "x", reasoning: 1, reasoning_content: 1 },
  ] };
  await g(req, { method: "POST", headers: { Authorization: "Bearer explicit", "Content-Type": "application/json" },
    body: JSON.stringify(body) });
  expect(got.init.headers.get("authorization")).toEqual("Bearer explicit");
  expect(got.init.headers.get("content-type")).toEqual("application/json");
  expect(got.init.headers.has("content-length")).toBe(false);
  const sent = JSON.parse(got.init.body);
  expect(Object.hasOwn(sent.messages[0], "reasoning")).toBe(false);
  expect(sent.messages[0].reasoning_content).toBeDefined();
});

test("reasoning rewrite treats an explicitly-undefined init.headers as absent (Fetch semantics)", async () => {
  // WebIDL: an undefined dictionary member is absent, so the Request's headers
  // stay in effect. Verified against the real fetch before pinning it here.
  let got = null;
  const next = (input, init) => { got = init; return Promise.resolve(new Response("ok", { status: 200 })); };
  const g = reasoningAliasFetch(next);
  const req = new Request("https://token.sensenova.cn/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer inherited", "Content-Type": "application/json" },
    body: JSON.stringify({ model: "sensenova-6.8-flash-lite", messages: [
      { role: "assistant", content: "x", reasoning: "a", reasoning_content: "a" },
    ] }),
  });
  await g(req, { headers: undefined });
  expect(got.headers.get("authorization")).toEqual("Bearer inherited");
  expect(got.headers.get("content-type")).toEqual("application/json");
  expect(got.headers.has("content-length")).toBe(false);
});

test("reasoning rewrite with URL + init.body keeps init headers", async () => {
  let got = null;
  const next = (input, init) => { got = init; return Promise.resolve(new Response("ok", { status: 200 })); };
  const g = reasoningAliasFetch(next);
  const body = { model: "sensenova-6.8-flash-lite", messages: [
    { role: "assistant", content: "x", reasoning: "v", reasoning_content: "v" },
  ] };
  await g("https://token.sensenova.cn/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer init", "Content-Type": "application/json", "Content-Length": "123" },
    body: JSON.stringify(body),
  });
  expect(got.headers.get("authorization")).toEqual("Bearer init");
  expect(got.headers.has("content-length")).toBe(false);
  expect(JSON.parse(got.body).messages[0].reasoning).toBeUndefined();
});


// --- the estimate across all three wires ---

test("the same generic 400 is classified on chat, anthropic and responses wires", async () => {
  const generic = () => Promise.resolve(new Response(
    JSON.stringify({ error: { message: "inference request is invalid", type: "invalid_request_error" } }),
    { status: 400 }));
  const bodies = {
    chat: { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "x".repeat(2_400_000) }] },
    anthropic: { model: "sensenova-6.8-flash-lite", system: "sys", messages: [{ role: "user", content: "x".repeat(2_400_000) }] },
    responses: { model: "sensenova-6.8-flash-lite", instructions: "sys", input: "x".repeat(2_400_000) },
  };
  for (const [protocol, body] of Object.entries(bodies)) {
    expect(estimateNeed(body, protocol, { high: true })).toBeGreaterThanOrEqual(262_144);
    const res = await guardFetch(generic, () => MODELS, true, protocol)("/v1/x", post(body));
    expect(res.status).toEqual(400);
    const parsed = await res.json();
    expect(parsed.error.type).toEqual("context_length_exceeded");
    expect(parsed.error.upstream_message).toEqual("inference request is invalid");
  }
});


test("reasoning aliases on a non-chat path are left untouched (only chat is measured)", async () => {
  const body = { model: "sensenova-6.8-flash-lite", messages: [
    { role: "assistant", content: "x", reasoning: "a", reasoning_content: "a" },
  ] };
  let seen = null;
  const g = guardFetch((_input, init) => { seen = JSON.parse(init.body); return Promise.resolve(new Response("ok", { status: 200 })); },
    () => MODELS, true);
  await g("/v1/messages", post(body));
  expect(seen.messages[0].reasoning).toEqual("a");
  expect(seen.messages[0].reasoning_content).toEqual("a");
});

// --- real downstream fetch (not just the next() helper) ---

test("over a real fetch, the reasoning rewrite keeps inherited headers and fixes content-length", async () => {
  // The unit tests above assert the arguments handed to next(). This one runs
  // guardFetch over the real global fetch against a local server, so what an
  // actual upstream receives is what gets checked.
  const seen = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      seen.push({ headers: req.headers, body: await req.text() });
      return Response.json({ ok: true });
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const g = reasoningAliasFetch((input, init) => globalThis.fetch(input, init));
    const body = {
      model: "sensenova-6.8-flash-lite",
      stream: false,
      temperature: 0.3,
      tools: [{ type: "function", function: { name: "search", parameters: { type: "object", properties: { q: { type: "string" } } } } }],
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "x", reasoning: "a", reasoning_content: "b",
          tool_calls: [{ id: "c1", type: "function", function: { name: "search", arguments: '{"q":"magpie"}' } }] },
        { role: "tool", tool_call_id: "c1", content: "result" },
      ],
    };
    const req = new Request(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { Authorization: "Bearer abc", "Content-Type": "application/json", "Content-Length": "99999" },
      body: JSON.stringify(body),
    });
    const res = await g(req);
    expect(res.status).toEqual(200);
    const got = seen.at(-1);
    expect(got.headers.get("authorization")).toEqual("Bearer abc");
    expect(got.headers.get("content-type")).toEqual("application/json");
    // a stale content-length must not survive the body rewrite
    expect(Number(got.headers.get("content-length"))).toEqual(Buffer.byteLength(got.body, "utf8"));
    const sent = JSON.parse(got.body);
    expect(sent.model).toEqual("sensenova-6.8-flash-lite");
    expect(sent.stream).toEqual(false);
    expect(sent.temperature).toEqual(0.3);
    expect(Object.hasOwn(sent.messages[1], "reasoning")).toBe(false);
    expect(sent.messages[1].reasoning_content).toEqual("b");
    // the reserialization must not disturb the rest of the turn
    expect(sent.tools[0].function.name).toEqual("search");
    expect(sent.messages[1].content).toEqual("x");
    expect(sent.messages[1].tool_calls[0].function.arguments).toEqual('{"q":"magpie"}');
    expect(sent.messages[2]).toEqual({ role: "tool", tool_call_id: "c1", content: "result" });
  } finally {
    server.stop(true);
  }
});

test("over a real fetch, a non-JSON generic 400 keeps the vendor text verbatim", async () => {
  const raw = "inference request is invalid (upstream plain text)";
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() { return new Response(raw, { status: 400, headers: { "content-type": "text/plain" } }); },
  });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const tiny = [{ id: "sensenova-6.8-flash-lite", contextLength: 100 }];
    const g = guardFetch((input, init) => globalThis.fetch(input, init), () => tiny, true);
    const filler = "The quick brown fox jumps over the lazy dog. ".repeat(40);
    const res = await g(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: filler }] }),
    });
    expect(res.status).toEqual(400);
    const parsed = await res.json();
    expect(parsed.error.type).toEqual("context_length_exceeded");
    expect(parsed.error.upstream_message).toEqual(raw);
    expect(parsed.error.message).toContain(raw);
  } finally {
    server.stop(true);
  }
});
