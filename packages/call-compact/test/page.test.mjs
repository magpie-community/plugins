import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageService } from "../src/page-service.mjs";
import { onRequest, onResponse } from "../src/counter.hooks.mjs";
import { listSessions } from "../src/store.mjs";
import { editSession, sessionView } from "../src/activity.mjs";
import { optionsOf } from "../src/options.mjs";
import * as middleware from "../src/trigger.middleware.js";
import { isTurnLimit } from "../src/turn-limit.js";

const request = { model: "xingchiapi/probe", input: [{ role: "user", content: "private fixture text, never persisted" }] };
const limit = { error: { code: "session_turn_limit_exceeded", message: "Upstream 100-turn cap" } };
async function context() {
  return { agent: "codex", protocol: "responses", model: "xingchiapi/probe", session: "test-session", state: {}, options: optionsOf({ providers: ["xingchiapi"], interval: 3, stateDir: await mkdtemp(join(tmpdir(), "call-compact-page-unit-")) }) };
}

for (const agent of ["codex", "claude", "claude-desktop"]) {
  test(`${agent}: manual compaction returns 0, confirms at 1, and does not reset the same summary twice`, async () => {
    const ctx = { ...await context(), agent, protocol: agent === "codex" ? "responses" : "anthropic" };
    const ordinary = agent === "codex" ? request : { model: "xingchiapi/probe", messages: [{ role: "user", content: "hello" }] };
    for (let i = 0; i < 2; i++) await onRequest(ordinary, { ...ctx, state: {} });
    const compact = agent === "codex" ? { ...request, input: [{ type: "compaction_trigger" }] } : { ...ordinary, system: "You are a helpful AI assistant tasked with summarizing conversations." };
    const compactCtx = { ...ctx, state: {} };
    await onRequest(compact, compactCtx);
    let [s] = await listSessions(ctx.options.stateDir);
    assert.equal(s.count, 2);
    assert.equal(sessionView(s, ctx.options).status, "compacting");
    await onResponse({}, { ...compactCtx, success: true });
    [s] = await listSessions(ctx.options.stateDir);
    assert.equal(s.count, 0); assert.equal(s.cycle, 1);
    assert.equal(sessionView(s, ctx.options).status, "summary-ready");
    const summary = agent === "codex" ? { ...request, input: [{ type: "compaction", id: "manual", encrypted_content: "new" }] } : { ...ordinary, messages: [{ role: "user", content: "This session is being continued from a previous conversation that ran out of context. Manual summary." }] };
    await onRequest(summary, { ...ctx, state: {} });
    [s] = await listSessions(ctx.options.stateDir);
    assert.equal(s.count, 1); assert.equal(s.cycle, 1); assert.equal(s.pendingSummary, undefined);
    await onRequest(summary, { ...ctx, state: {} });
    [s] = await listSessions(ctx.options.stateDir);
    assert.equal(s.count, 2); assert.equal(s.cycle, 1);
  });
}

test("failed compaction keeps its count; a summary that was not installed restores the original count", async () => {
  const ctx = await context();
  const compact = { ...request, input: [{ type: "compaction_trigger" }] };
  await onRequest(request, { ...ctx, state: {} });
  const failed = { ...ctx, state: {} }; await onRequest(compact, failed);
  await onResponse(null, { ...failed, success: false });
  let [s] = await listSessions(ctx.options.stateDir);
  assert.equal(s.count, 1); assert.equal(s.cycle, 0);
  const ready = { ...ctx, state: {} }; await onRequest(compact, ready);
  await onResponse({}, { ...ready, success: true });
  await onRequest(request, { ...ctx, state: {} });
  [s] = await listSessions(ctx.options.stateDir);
  assert.equal(s.count, 2); assert.equal(s.cycle, 0);
  assert.ok(s.events.some(e => e.type === "summary-unconfirmed"));
});

test("Codex standalone compaction binds to the existing thread through client metadata", async () => {
  const ctx = await context();
  await onRequest(request, ctx);
  const compactCtx = { ...ctx, session: "", state: {} };
  await onRequest({ ...request, client_metadata: { thread_id: ctx.session }, input: [{ role: "user", content: "You are performing a CONTEXT CHECKPOINT COMPACTION. Summarize." }] }, compactCtx);
  await onResponse({}, { ...compactCtx, success: true });
  const records = await listSessions(ctx.options.stateDir);
  assert.equal(records.length, 1);
  assert.equal(records[0].session, ctx.session);
  assert.equal(records[0].count, 0);
  assert.equal(records[0].cycle, 1);
});

test("repeated summary below threshold resets when its trailing turns shrink, even if retained context grows", async () => {
  const ctx = await context();
  const summary = { role: "user", content: "Another language model started to solve this problem and produced a summary of its thinking process. Same summary." };
  const message = { role: "user", content: "continue" };
  await onRequest(request, { ...ctx, state: {} });
  await onRequest({ ...request, input: [summary, message] }, { ...ctx, state: {} });
  await onRequest({ ...request, input: [summary, message, { role: "assistant", content: "done" }, message] }, { ...ctx, state: {} });
  await onRequest({ ...request, input: [message, message, summary, message] }, { ...ctx, state: {} });
  const [state] = await listSessions(ctx.options.stateDir);
  assert.equal(state.count, 1);
  assert.equal(state.cycle, 2);
});

test("late response cannot overwrite a newer request, and missing completions keep counting", async () => {
  const first = await context();
  const second = { ...first, state: {} };
  await onRequest(request, first); await onRequest(request, second);
  await onResponse({}, { ...first, success: false });
  const [s] = await listSessions(first.options.stateDir);
  assert.equal(s.lastResponse, "pending");
  assert.equal(s.count, 2);
  assert.equal(JSON.stringify(s).includes("private fixture text"), false);
});

test("exact turn-limit errors arm the next signal below threshold and appear in the page", async () => {
  const ctx = await context();
  await onRequest(request, ctx);
  await onResponse(limit, { ...ctx, success: false });
  const [s] = await listSessions(ctx.options.stateDir);
  assert.equal(s.turnLimitErrors, 1);
  assert.equal(sessionView(s, ctx.options).status, "turn-limit");
  const next = { ...ctx, state: {} };
  await onRequest(request, next);
  assert.equal(next.state.callCompact.trigger, true);
  assert.equal(next.state.callCompact.cycle, 0);
  await onRequest({ ...request, input: [{ type: "compaction", id: "new", encrypted_content: "summary" }] }, { ...ctx, state: {} });
  const [after] = await listSessions(ctx.options.stateDir);
  assert.equal(after.turnLimitPending, false);
  assert.equal(after.count, 1);
});

test("a successful compaction clears a pending turn limit; confirmation does not retrigger it", async () => {
  const ctx = await context();
  await onRequest(request, ctx);
  await onResponse(limit, { ...ctx, success: false });
  const compactCtx = { ...ctx, state: {} };
  await onRequest({ ...request, input: [{ type: "compaction_trigger" }] }, compactCtx);
  await onResponse({}, { ...compactCtx, success: true });
  const nextCtx = { ...ctx, state: {} };
  await onRequest({ ...request, input: [{ type: "compaction", id: "limit-recovery", encrypted_content: "summary" }] }, nextCtx);
  const [state] = await listSessions(ctx.options.stateDir);
  assert.equal(state.turnLimitPending, false);
  assert.equal(nextCtx.state.callCompact.trigger, false);
});

test("only the specific cap is converted to a Claude native context error; Codex errors stay errors", () => {
  const plan = { recoverTurnLimit: true };
  const ctx = { state: { callCompact: plan }, protocol: "anthropic", status: 400 };
  assert.equal(middleware.onResponse(limit, ctx).error.type, "invalid_request_error");
  assert.match(middleware.onEvent({ type: "error", ...limit }, ctx).error.message, /prompt is too long/);
  for (const error of [{ code: "rate_limit_exceeded" }, { code: "invalid_api_key" }, { message: "quota exhausted" }, { message: "invalid request" }]) {
    assert.equal(isTurnLimit({ error }), false);
    assert.equal(middleware.onResponse({ error }, ctx), undefined);
  }
  assert.equal(middleware.onResponse(limit, { ...ctx, protocol: "responses" }), undefined);
  assert.equal(middleware.onResponse(limit, { ...ctx, state: { callCompact: { recoverTurnLimit: false } } }), undefined);
});

test("notes do not change activity time; a manual reset never claims native compaction", async () => {
  const ctx = await context(); await onRequest(request, ctx);
  const [s] = await listSessions(ctx.options.stateDir);
  await editSession(ctx.options.stateDir, s.key, "label", "My conversation");
  let [next] = await listSessions(ctx.options.stateDir);
  assert.equal(next.label, "My conversation"); assert.equal(next.updatedAt, s.updatedAt);
  await editSession(ctx.options.stateDir, s.key, "reset");
  [next] = await listSessions(ctx.options.stateDir);
  assert.equal(next.count, 0); assert.equal(next.cycle, 1);
  assert.equal(next.lastCompactionAt, undefined);
  assert.equal(next.events.at(-1).type, "manual-reset");
});

test("local page service reads live state, requires its page token, and applies record edits", async t => {
  const probe = createServer(); await new Promise(r => probe.listen(0, "127.0.0.1", r));
  const pagePort = probe.address().port; await new Promise(r => probe.close(r));
  const ctx = await context(); await onRequest(request, ctx);
  const server = await startPageService({ ...ctx.options, pagePort });
  t.after(() => { server.closeAllConnections(); return new Promise(r => server.close(r)); });
  const base = `http://127.0.0.1:${pagePort}`;
  const page = await fetch(base); const html = await page.text();
  assert.match(page.headers.get("content-security-policy"), /sandbox allow-scripts/);
  assert.equal(page.headers.get("access-control-allow-origin"), null);
  const token = /name="call-compact-token" content="([a-f0-9]+)"/.exec(html)[1];
  assert.equal((await fetch(base + "/api/sessions")).status, 403);
  const headers = { "X-Call-Compact-Token": token, Origin: "null" };
  const response = await fetch(base + "/api/sessions", { headers });
  const data = await response.json();
  assert.equal(data.sessions.length, 1); assert.equal(data.sessions[0].count, 1);
  assert.equal(response.headers.get("access-control-allow-origin"), "null");
  const result = await fetch(base + "/api/session", { method: "POST", headers, body: JSON.stringify({ key: data.sessions[0].key, action: "label", value: "From page" }) });
  assert.equal(result.status, 200);
  assert.equal((await listSessions(ctx.options.stateDir))[0].label, "From page");
  assert.equal((await fetch(base + "/api/sessions", { headers: { ...headers, Origin: "https://other.example" } })).status, 403);
});

test("a malformed session record does not break the sessions API", async t => {
  const ctx = await context();
  await onRequest(request, ctx);
  const corruptedPath = join(ctx.options.stateDir, `${"0".repeat(64)}.json`);
  const corrupted = Buffer.alloc(64);
  await writeFile(corruptedPath, corrupted);

  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const pagePort = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const server = await startPageService({ ...ctx.options, pagePort });
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });

  const base = `http://127.0.0.1:${pagePort}`;
  const html = await (await fetch(base)).text();
  const token = /name="call-compact-token" content="([a-f0-9]+)"/.exec(html)[1];
  const response = await fetch(`${base}/api/sessions`, {
    headers: { "X-Call-Compact-Token": token, Origin: "null" },
  });

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.sessions.length, 1);
  assert.equal(data.sessions[0].count, 1);
  assert.deepEqual(await readFile(corruptedPath), corrupted);
});
