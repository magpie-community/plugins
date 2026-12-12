import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onRequest, onResponse } from "../src/counter.hooks.mjs";
import * as middleware from "../src/trigger.middleware.js";
import { BRIDGE } from "../src/bridge.js";
import { listSessions } from "../src/store.mjs";
import { optionsOf } from "../src/options.mjs";
import { CODEX_SUMMARY_PREFIX, CLAUDE_SUMMARY_PREFIX } from "../src/protocol.mjs";

async function context(extra = {}) {
  return {
    protocol: "responses", agent: "codex", session: "session-one", model: "xingchiapi/probe",
    path: "/v1/responses", state: {},
    options: { providers: ["xingchiapi"], interval: 3, triggerTokens: 950000, stateDir: await mkdtemp(join(tmpdir(), "call-compact-unit-")) },
    ...extra,
  };
}

function body(protocol = "responses", history = [{ role: "user", content: "Continue." }]) {
  return { model: "xingchiapi/probe", stream: true, [protocol === "responses" ? "input" : "messages"]: history, tools: [{ type: "function", name: "test_tool" }] };
}

function completed() {
  return { type: "response.completed", response: { status: "completed", usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 }, output: [{ type: "function_call", call_id: "keep", arguments: "{}" }] } };
}

test("100 model requests count inside one user turn; marker never reaches the provider", async () => {
  const ctx = await context();
  ctx.options.interval = 100;
  const history = [{ role: "user", content: "One user prompt" }];
  for (let count = 1; count <= 100; count++) {
    const request = body("responses", history);
    const rewritten = await onRequest(request, { ...ctx, state: {} });
    assert.equal(rewritten[BRIDGE].trigger, count === 100);
    const sync = { protocol: "responses", state: {} };
    middleware.onRequest(rewritten, sync);
    assert.equal(BRIDGE in rewritten, false);
    assert.deepEqual(rewritten.tools, request.tools);
    const event = completed();
    const reply = middleware.onEvent(event, sync) || event;
    assert.equal(reply.response.usage.input_tokens, count === 100 ? 950000 : 100);
    assert.equal(reply.response.output[0].call_id, "keep");
    history.push({ type: "function_call", call_id: `c${count}`, name: "test_tool", arguments: "{}" });
    history.push({ type: "function_call_output", call_id: `c${count}`, output: "ok" });
  }
  const [state] = await listSessions(ctx.options.stateDir);
  assert.equal(state.count, 100);
});

test("count survives missed completion notifications and a fresh hook context", async () => {
  const ctx = await context();
  await onRequest(body(), ctx);
  await onRequest(body(), { ...ctx, state: {} });
  const result = await onRequest(body(), { ...ctx, state: {} });
  assert.equal(result[BRIDGE].trigger, true);
  await onResponse(null, { ...ctx, success: false });
  assert.equal((await listSessions(ctx.options.stateDir))[0].count, 3);
});

test("independent sessions and providers; model switches within a provider share a counter", async () => {
  const ctx = await context();
  await onRequest(body(), ctx);
  await onRequest(body(), { ...ctx, model: "xingchiapi/other-model", state: {} });
  await onRequest(body(), { ...ctx, session: "second", state: {} });
  const result = await listSessions(ctx.options.stateDir);
  assert.equal(result.find(x => x.session === "session-one").count, 2);
  assert.equal(result.find(x => x.session === "second").count, 1);
  assert.equal(await onRequest(body(), { ...ctx, model: "another/probe" }), undefined);
});

test("new native Codex checkpoint resets once; retained checkpoint does not reset every request", async () => {
  const ctx = await context();
  for (let i = 0; i < 3; i++) await onRequest(body(), { ...ctx, state: {} });
  const history = [{ type: "compaction", id: "cmp_new", encrypted_content: "opaque-summary" }];
  const next = await onRequest(body("responses", history), { ...ctx, state: {} });
  assert.equal(next[BRIDGE].trigger, false);
  await onRequest(body("responses", [...history, { role: "user", content: "next" }]), { ...ctx, state: {} });
  const [state] = await listSessions(ctx.options.stateDir);
  assert.equal(state.count, 2);
  assert.equal(state.cycle, 1);
});

for (const [protocol, agent, prefix] of [["responses", "codex", CODEX_SUMMARY_PREFIX], ["anthropic", "claude", CLAUDE_SUMMARY_PREFIX]]) {
  test(`${agent} recognizes expanded summary and excludes summary generation`, async () => {
    const ctx = await context({ protocol, agent });
    await onRequest(body(protocol), ctx);
    const history = [{ role: "user", content: prefix + "\nNew compacted summary." }];
    await onRequest(body(protocol, history), { ...ctx, state: {} });
    await onRequest(body(protocol, [...history, { role: "user", content: "continue" }]), { ...ctx, state: {} });
    const [state] = await listSessions(ctx.options.stateDir);
    assert.equal(state.count, 2);
    assert.equal(state.cycle, 1);
    const compact = body(protocol, [{ role: "user", content: "CRITICAL: text only. Your task is to create a detailed summary of the conversation so far." }]);
    assert.equal(await onRequest(compact, { ...ctx, state: {} }), undefined);
    assert.equal((await listSessions(ctx.options.stateDir))[0].count, 2);
  });
}

test("failed compaction does not reset or disarm; only new history does", async () => {
  const ctx = await context();
  for (let i = 0; i < 3; i++) await onRequest(body(), { ...ctx, state: {} });
  assert.equal(await onRequest(body("responses", [{ type: "compaction_trigger" }]), ctx), undefined);
  assert.equal((await onRequest(body(), { ...ctx, state: {} }))[BRIDGE].trigger, true);
  assert.equal((await listSessions(ctx.options.stateDir))[0].count, 4);
});

test("same-session concurrent requests do not lose increments", async () => {
  const ctx = await context();
  await Promise.all(Array.from({ length: 25 }, () => onRequest(body(), { ...ctx, state: {} })));
  assert.equal((await listSessions(ctx.options.stateDir))[0].count, 25);
});

test("Claude stream patches both initial and final usage without changing tool output", () => {
  const ctx = { protocol: "anthropic", state: { callCompact: { trigger: true, triggerTokens: 1000000 } } };
  const start = { type: "message_start", message: { usage: { input_tokens: 30, cache_read_input_tokens: 100 }, content: [] } };
  const delta = { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { input_tokens: 31, output_tokens: 8 } };
  assert.equal(middleware.onEvent(start, ctx).message.usage.input_tokens, 1000000);
  assert.equal(middleware.onEvent(delta, ctx).usage.input_tokens, 1000000);
  assert.equal(delta.usage.output_tokens, 8);
  assert.equal(delta.delta.stop_reason, "tool_use");
});

test("non-streaming success is patched; errors and incomplete responses are left intact", () => {
  const ctx = { protocol: "responses", status: 200, state: { callCompact: { trigger: true, triggerTokens: 1000 } } };
  const reply = completed().response;
  assert.equal(middleware.onResponse(reply, ctx).usage.total_tokens, 1010);
  assert.equal(middleware.onResponse({ error: "bad" }, { ...ctx, status: 400 }), undefined);
  assert.equal(middleware.onEvent({ type: "response.incomplete", response: {} }, ctx), undefined);
});

test("unknown sessions, disabled plugin, and unrelated clients are skipped", async () => {
  const ctx = await context();
  for (const extra of [{ session: "" }, { agent: "other" }, { options: { ...ctx.options, enabled: false } }]) {
    assert.equal(await onRequest(body(), { ...ctx, ...extra }), undefined);
  }
  const request = body("anthropic");
  request.metadata = { user_id: JSON.stringify({ session_id: "claude-metadata-session" }) };
  assert.ok(await onRequest(request, { ...ctx, protocol: "anthropic", agent: "claude", session: "" }));
});

test("invalid intervals are reported instead of quietly selecting another trigger", () => {
  for (const interval of [0, -1, "100", 1.5]) assert.throws(() => optionsOf({ interval }), /positive integer/);
});
