// Tests for the SenseNova plugin-local context guard.
// Run: bun test packages/sensenova/context-guard.test.mjs
import { expect, test } from "bun:test";
import {
  estimateNeed,
  guardFetch,
  modelIdOf,
  readBodyText,
  windowForModel,
} from "./lib/context-guard.mjs";

const MODELS = [
  { id: "sensenova-6.8-flash-lite", contextLength: 262_144, maxCompletionTokens: 65_536 },
  { id: "deepseek-flash", contextLength: 1_048_576, maxCompletionTokens: 65_536 },
];

const post = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("modelIdOf / windowForModel / estimateNeed basics", () => {
  const body = { model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: "hi" }], max_tokens: 100 };
  expect(modelIdOf(body)).toEqual("sensenova-6.8-flash-lite");
  expect(windowForModel(MODELS, "sensenova-6.8-flash-lite")).toEqual(262_144);
  expect(windowForModel(MODELS, "vendor/sensenova-6.8-flash-lite")).toEqual(262_144);
  const need = estimateNeed(body);
  expect(need > 100).toEqual(true);
});

test("over-window request is rejected locally, upstream not called", async () => {
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("upstream", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  // 262144 tokens needs ~786KB of text; 800KB filler should exceed it.
  const huge = "x".repeat(800_000);
  const res = await fetch("/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite",
    messages: [{ role: "user", content: huge }],
    max_tokens: 1000,
  }));
  expect(res.status).toEqual(400);
  const body = await res.json();
  expect(body.error.type).toEqual("context_length_exceeded");
  expect(body.error.code).toEqual("context_length_exceeded");
  expect(body.error.message).toContain("context window of 262144");
  expect(typeof body.error.prompt_tokens).toEqual("number");
  expect(body.error.limit).toEqual(262_144);
  expect(called).toEqual(0);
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

test("upstream generic 400 is NOT rewritten (5486 lesson)", async () => {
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

test("unknown model / disabled guard passes through", async () => {
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const enabledFetch = guardFetch(upstream, () => MODELS, true);
  await enabledFetch("/v1/chat/completions", post({ model: "unknown-model", messages: [] }));
  const disabledFetch = guardFetch(upstream, () => MODELS, false);
  const huge = "x".repeat(800_000);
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

// --- boundary / adversarial cases (added after red-green calibration) ---

test("boundary: need==window rejects (conservative >=); need==window-1 passes", async () => {
  const tiny = [{ id: "tiny", contextLength: 10_000 }];
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => tiny, true);

  // Build a body whose JSON-byte/3 equals exactly 10_000 with max_tokens=0.
  // estimateNeed uses JSON.stringify({m:[...],t:[]}); binary-search the filler length.
  const sizeAt = (n) => estimateNeed({ model: "tiny", messages: [{ role: "user", content: "x".repeat(n) }], max_tokens: 0 });
  let lo = 0, hi = 40_000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (sizeAt(mid) < 10_000) lo = mid + 1; else hi = mid;
  }
  const exact = { model: "tiny", messages: [{ role: "user", content: "x".repeat(lo) }], max_tokens: 0 };
  expect(estimateNeed(exact)).toEqual(10_000);
  // The guard is deliberately conservative: need >= window is rejected.
  const res = await fetch("/v1/chat/completions", post(exact));
  expect(res.status).toEqual(400);
  expect(called).toEqual(0);

  const under = { ...exact, messages: [{ role: "user", content: "x".repeat(lo - 1) }] };
  expect(estimateNeed(under)).toEqual(9_999);
  const res2 = await fetch("/v1/chat/completions", post(under));
  expect(res2.status).toEqual(200);
  expect(called).toEqual(1);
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

test("max_completion_tokens is used when max_tokens absent", async () => {
  const tiny = [{ id: "tiny2", contextLength: 1_000 }];
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => tiny, true);
  const res = await fetch("/v1/chat/completions", post({
    model: "tiny2", messages: [{ role: "user", content: "hi" }], max_completion_tokens: 2_000,
  }));
  expect(res.status).toEqual(400);
  expect(called).toEqual(0);
  const body = await res.json();
  expect(body.error.type).toEqual("context_length_exceeded");
});

test("guardFetch works with a Request input, not just init.body", async () => {
  let called = 0;
  const upstream = () => { called++; return Promise.resolve(new Response("ok", { status: 200 })); };
  const fetch = guardFetch(upstream, () => MODELS, true);
  const huge = "x".repeat(800_000);
  const req = new Request("https://token.sensenova.cn/v1/chat/completions", post({
    model: "sensenova-6.8-flash-lite", messages: [{ role: "user", content: huge }], max_tokens: 1000,
  }));
  const res = await fetch(req);
  expect(res.status).toEqual(400);
  expect(called).toEqual(0);
});
