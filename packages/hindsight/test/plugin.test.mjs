import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { configuration } from "../lib/config.mjs";
import { createPlugin } from "../lib/plugin.mjs";
import { memoryBlock, OPEN } from "../lib/protocol.mjs";

const request = () => ({ model: "cheap", messages: [{ role: "user", content: "What is the codeword?" }] });
const reply = { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "synthetic answer" } }] };

function context(options = {}, extra = {}) {
  return {
    origin: "local", protocol: "chat", agent: "claude", session: "test-session", success: true,
    options: { agents: [], ...options }, state: {}, reports: [],
    report(code, bytes) { this.reports.push({ code, bytes }); },
    ...extra
  };
}

function mockHindsight(calls, memories = ["SYNTHETIC_RECALL_7F3C9A"]) {
  return async (url, init) => {
    const payload = JSON.parse(init.body);
    calls.push({ url, payload });
    if (url.endsWith("/memories/recall")) return Response.json({ results: memories.map(text => ({ text })) });
    if (url.endsWith("/memories")) return Response.json({ success: true, async: true, operation_ids: ["operation-test"] });
    throw new Error(`unexpected URL: ${url}`);
  };
}

test("package declares asynchronous hooks and safe defaults", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.main, "./page/service.mjs");
  assert.equal(pkg.magpie.hooks, "./hooks.mjs");
  assert.equal(pkg.license, "Apache-2.0");
  assert.equal(pkg.magpie.options.capture, false);
  assert.equal(pkg.magpie.options.hindsight_api, "http://127.0.0.1:8888");
  assert.equal(pkg.magpie.options.bank, "hermes");
  assert.equal(pkg.magpie.options.recall_max_tokens, 1024);
  assert.equal(pkg.magpie.options.gatewayTimeoutMs, 5000);
  assert.equal(configuration(pkg.magpie.options).agent_mode, "auto");
  assert.ok(pkg.keywords.includes("magpie-plugin"));
  const entry = await import("../hooks.mjs");
  assert.equal(typeof entry.onRequest, "function");
  assert.equal(typeof entry.onResponse, "function");
});

test("recall is attached to the user turn, and capture is off by default", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const ctx = context();
  const changed = await plugin.onRequest(request(), ctx);

  assert.ok(changed);
  assert.equal(changed.messages.length, 1, "no system message is added");
  assert.equal(changed.messages[0].role, "user");
  assert.ok(changed.messages[0].content.startsWith("What is the codeword?"));
  assert.ok(changed.messages[0].content.includes(OPEN));
  assert.match(changed.messages[0].content, /SYNTHETIC_RECALL_7F3C9A/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:8888/v1/default/banks/hermes/memories/recall");
  assert.equal(calls[0].payload.query, "What is the codeword?");
  assert.equal(calls[0].payload.max_tokens, 1024);
  assert.ok(ctx.reports.some(r => r.code === "ready"));

  await plugin.onResponse(reply, ctx);
  assert.equal(calls.length, 1, "default capture must not call retain");
});

test("a turn recalls once; tool-loop replays are sticky and history is re-attached", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const ctx = context({ capture: true });

  // Turn 1: single user message.
  const first = await plugin.onRequest(request(), ctx);
  const firstState = ctx.state.hindsight;
  assert.ok(firstState);
  const injectedText = first.messages[0].content;
  assert.equal(calls.length, 1);

  // Tool loop: the agent resends the ORIGINAL (uninjected) conversation.
  const second = await plugin.onRequest(request(), ctx);
  assert.ok(ctx.state.hindsight);
  assert.notEqual(ctx.state.hindsight, firstState);
  assert.equal(calls.length, 1, "no second recall for the same turn");
  assert.equal(second.messages[0].content, injectedText, "same block, byte for byte");

  // Turn 2 arrives: history is replayed for turn 1, only turn 2 is recalled.
  const ctx2 = context();
  const body2 = {
    model: "cheap",
    messages: [
      { role: "user", content: "What is the codeword?" },
      { role: "assistant", content: "intermediate" },
      { role: "user", content: "Next question" }
    ]
  };
  // Same conversation (same session) so the turn-1 cache applies.
  ctx2.session = ctx.session;
  const changed2 = await plugin.onRequest(body2, ctx2);
  assert.equal(calls.length, 2, "only the new turn is recalled");
  assert.equal(calls[1].payload.query, "Next question");
  assert.ok(changed2.messages[0].content.includes(OPEN), "history turn keeps its block");
  assert.equal(changed2.messages[0].content, injectedText);
  assert.ok(changed2.messages[2].content.includes(OPEN));
  assert.ok(changed2.messages[2].content.startsWith("Next question"));
});

test("ctx.query wins over raw user text", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const ctx = context({}, { query: "stripped clean query" });
  await plugin.onRequest(request(), ctx);
  assert.equal(calls[0].payload.query, "stripped clean query");
});

test("capture opt-in retains the current turn asynchronously to the same hermes bank", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls, []) });
  const ctx = context({ capture: true, recall_max_tokens: 64 });
  await plugin.onRequest(request(), ctx);
  // An in-flight options edit must not redirect this turn to another bank.
  ctx.options = { capture: true, bank: "hermes-dsh" };
  await plugin.onResponse(reply, ctx);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "http://127.0.0.1:8888/v1/default/banks/hermes/memories/recall");
  assert.equal(calls[1].url, "http://127.0.0.1:8888/v1/default/banks/hermes/memories");
  assert.equal(calls[1].payload.async, true);
  assert.equal(calls[1].payload.items.length, 1);
  const item = calls[1].payload.items[0];
  assert.match(item.content, /What is the codeword\?/);
  assert.match(item.content, /synthetic answer/);
  assert.match(item.document_id, /^magpie-[a-f0-9]{64}$/);
  assert.deepEqual(item.metadata, { source: "magpie-hindsight", agent: "claude", protocol: "chat" });
  assert.ok(ctx.reports.some(r => r.code === "submitted"));
});

test("agent filter skips both recall and capture", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const ctx = context({ capture: true, agents: ["Another Agent"] });
  assert.equal(await plugin.onRequest(request(), ctx), undefined);
  await plugin.onResponse(reply, ctx);
  assert.equal(calls.length, 0);
  assert.ok(ctx.reports.some(r => r.code === "skipped"));
});

test("failed bank checks and pre-dispatch cancellation release the retain reservation", async () => {
  for (const failure of ["missing", "throw", "cancel"]) {
    const calls = [];
    let checks = 0;
    const plugin = createPlugin({
      fetcher: mockHindsight(calls),
      checkBank: async () => {
        if (++checks > 1 || failure === "cancel") return true;
        if (failure === "throw") throw new Error("verification failed");
        return false;
      }
    });
    const ctx = context({ capture: true });
    await plugin.onRequest(request(), ctx);
    if (failure === "cancel") ctx.signal = AbortSignal.abort();
    await plugin.onResponse(reply, ctx);
    assert.equal(calls.length, 1);
    delete ctx.signal;
    await plugin.onResponse(reply, ctx);
    await plugin.onResponse(reply, ctx);
    assert.equal(calls.filter(c => c.url.endsWith("/memories")).length, 1);
  }
});

test("an uncertain retain result keeps its reservation", async () => {
  let writes = 0;
  const plugin = createPlugin({
    fetcher: async url => {
      if (url.endsWith("/recall")) return Response.json({ results: [] });
      writes++;
      throw new Error("connection lost after dispatch");
    }
  });
  const ctx = context({ capture: true });
  await plugin.onRequest(request(), ctx);
  await plugin.onResponse(reply, ctx);
  await plugin.onResponse(reply, ctx);
  assert.equal(writes, 1);
});

test("Hindsight failure leaves the model request unchanged", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: async (url, init) => {
    calls.push({ url, payload: JSON.parse(init.body) });
    return Response.json({ error: "unavailable" }, { status: 503 });
  } });
  const ctx = context();
  assert.equal(await plugin.onRequest(request(), ctx), undefined);
  assert.ok(ctx.reports.some(r => r.code === "unavailable"));
  await plugin.onResponse(reply, ctx);
  assert.equal(calls.length, 1, "capture remains off after recall failure");
});

test("incomplete model answers are not captured", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls, []) });
  const ctx = context({ capture: true });
  await plugin.onRequest(request(), ctx);
  await plugin.onResponse({ choices: [{ finish_reason: "length", message: { content: "partial" } }] }, ctx);
  assert.equal(calls.length, 1);
  assert.ok(ctx.reports.some(r => r.code === "skipped"));
});

test("remote API without opt-in fails closed with no fetch", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const ctx = context({ hindsight_api: "https://hindsight.example.com" });
  assert.equal(await plugin.onRequest(request(), ctx), undefined);
  assert.equal(calls.length, 0, "no opt-in, no data leaves the machine");
  assert.ok(ctx.reports.some(r => r.code === "invalid"));
});

test("origin guard refuses remote, gateway-key and missing origin with no fetch", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  for (const origin of ["remote", "gateway-key", undefined]) {
    const ctx = context({}, { origin });
    assert.equal(await plugin.onRequest(request(), ctx), undefined);
    assert.ok(ctx.reports.some(r => r.code === "skipped"));
  }
  assert.equal(calls.length, 0);
});

test("the gateway accepts Magpie's own local agents using its built-in key", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const ctx = context({}, { origin: "magpie-key", agent: "codex" });
  assert.match((await plugin.onRequest(request(), ctx)).messages[0].content, /SYNTHETIC_RECALL/);
  assert.equal(calls.length, 1);
});

test("empty and failed recalls preserve previously injected conversation history", async () => {
  let calls = 0;
  const plugin = createPlugin({ fetcher: async () => {
    calls++;
    if (calls === 3) return new Response(null, { status: 503 });
    return Response.json({ results: calls === 1 ? [{ text: "earlier memory" }] : [] });
  } });
  const first = await plugin.onRequest(request(), context());
  for (const next of ["No matching memory", "Hindsight is offline"]) {
    const body = request();
    body.messages.push({ role: "assistant", content: "Earlier answer" }, { role: "user", content: next });
    const result = await plugin.onRequest(body, context());
    assert.equal(result?.messages[0].content, first.messages[0].content);
    assert.equal(result?.messages[2].content, next);
  }
  assert.equal(calls, 3);
});

test("capture follows incremental Responses tool calls and ignores their preambles", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const responses = () => context({ capture: true }, { protocol: "responses", agent: "codex" });
  const start = responses();
  await plugin.onRequest({ input: "Original question" }, start);
  await plugin.onResponse({ id: "resp_1", status: "completed", output_text: "Checking", output: [
    { type: "function_call", call_id: "call_1" }
  ] }, start);
  assert.equal(calls.length, 1);

  const followup = responses();
  assert.equal(await plugin.onRequest({ previous_response_id: "resp_1",
    input: [{ type: "function_call_output", call_id: "call_1", output: "private result" }]
  }, followup), undefined);
  await plugin.onResponse({ status: "completed", output_text: "Final answer" }, followup);
  assert.equal(calls.length, 2);
  assert.match(calls[1].payload.items[0].content, /Original question[\s\S]+Final answer/);
  assert.doesNotMatch(calls[1].payload.items[0].content, /private result|Checking/);
});

test("an incremental Responses continuation cannot cross credentials", async t => {
  const env = process.env;
  process.env = { ...env, MAGPIE_HINDSIGHT_API_URL: "http://127.0.0.1:8888" };
  t.after(() => { process.env = env; });
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const responses = key => {
    process.env.MAGPIE_HINDSIGHT_API_KEY = key;
    return context({ capture: true, api_key_env: "MAGPIE_HINDSIGHT_API_KEY" }, { protocol: "responses", agent: "codex" });
  };
  const start = responses("first-key");
  await plugin.onRequest({ input: "Original question" }, start);
  await plugin.onResponse({ id: "resp_1", status: "completed", output: [
    { type: "function_call", call_id: "call_1" }
  ] }, start);
  const result = { previous_response_id: "resp_1",
    input: [{ type: "function_call_output", call_id: "call_1", output: "result" }] };
  const wrong = responses("other-key");
  await plugin.onRequest(result, wrong);
  assert.equal(wrong.state.hindsight, undefined);
  const right = responses("first-key");
  await plugin.onRequest(result, right);
  assert.equal(right.state.hindsight.query, "Original question");
  assert.doesNotMatch(JSON.stringify(right.state), /first-key|api_key/);
});

test("an already-injected turn skips recall but still captures with fresh state", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const ctx = context({ capture: true });
  const body = request();
  body.messages[0].content += "\n\n" + memoryBlock(["previously recalled"], 128);
  const changed = await plugin.onRequest(body, ctx);
  assert.ok(changed);
  assert.equal(calls.length, 0);
  assert.ok(ctx.state.hindsight);
  assert.ok(ctx.reports.some(r => r.code === "skipped"));
  await plugin.onResponse(reply, ctx);
  assert.equal(calls.filter(c => c.url.endsWith("/memories")).length, 1);
  assert.doesNotMatch(calls[0].payload.items[0].content, /previously recalled|hindsight-memories/);
});

test("capture survives the tool loop's final request", async () => {
  const calls = [];
  const plugin = createPlugin({ fetcher: mockHindsight(calls) });
  const c1 = context({ capture: true });
  await plugin.onRequest({ messages: [{ role: "user", content: "What is the codeword?" }] }, c1);
  assert.ok(c1.state.hindsight);
  await plugin.onResponse({ choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "t", type: "function", function: { name: "f", arguments: "{}" } }] } }] }, c1);
  const c2 = context({ capture: true });
  await plugin.onRequest({ messages: [
    { role: "user", content: "What is the codeword?" },
    { role: "assistant", content: null, tool_calls: [{ id: "t", type: "function", function: { name: "f", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t", content: "ok" }
  ] }, c2);
  assert.ok(c2.state.hindsight);
  await plugin.onResponse(reply, c2);
  assert.equal(calls.filter(c => c.url.endsWith("/memories")).length, 1);
});
