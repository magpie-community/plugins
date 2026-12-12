import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countRequest, onRequest, onResponse } from "../src/counter.hooks.mjs";
import { counterKey, identityOf } from "../src/identity.mjs";
import { listSessions, updateSession } from "../src/store.mjs";
import { editSession, sessionView } from "../src/activity.mjs";
import { optionsOf } from "../src/options.mjs";
import * as middleware from "../src/trigger.middleware.js";
import { CLAUDE_SUMMARY_PREFIX } from "../src/protocol.mjs";

for (const agent of ["codex", "claude-desktop", "claude"]) {
  test(`${agent}: main and two children have independent counts, signals, recovery and manual compaction`, async () => {
    const options = optionsOf({ providers: ["vendor"], interval: 3, stateDir: await mkdtemp(join(tmpdir(), "call-compact-isolation-")) });
    const protocol = agent === "codex" ? "responses" : "anthropic";
    const ctx = { agent, session: "family", protocol, model: "vendor/probe", options };
    const body = { model: "vendor/probe", [protocol === "responses" ? "input" : "messages"]: [{ role: "user", content: "fixture" }] };
    const request = async (subagent = "", value = body) => {
      const requestCtx = { ...ctx, subagent, thread: subagent || "family", state: {} };
      await countRequest(value, requestCtx);
      return requestCtx;
    };
    await request();
    await request("child-b");
    let child;
    for (let i = 0; i < 3; i++) child = await request("child-a");
    assert.equal(child.state.callCompact.trigger, true);
    const signal = middleware.onEvent(protocol === "responses" ? { type: "response.completed", response: { status: "completed", usage: { input_tokens: 10 } } } : { type: "message_delta", usage: { input_tokens: 10 } }, child);
    await onResponse(protocol === "responses" ? signal.response : { usage: signal.usage }, { ...child, success: true });
    const before = await listSessions(options.stateDir);
    assert.equal(before.length, 3);
    const main = before.find(s => s.role === "main"), sibling = before.find(s => s.subagent === "child-b");
    assert.equal(main.count, 1); assert.equal(main.signals, 0); assert.equal(main.cycle, 0);
    assert.equal(sibling.count, 1); assert.equal(sibling.signals, 0);
    // An upstream cap in one child must not arm either the main or its sibling.
    await onResponse({ error: { code: "session_turn_limit_exceeded" } }, { ...child, success: false });
    const limited = await request("child-a");
    assert.equal(limited.state.callCompact.trigger, true);
    const compactBody = { ...body, [protocol === "responses" ? "input" : "messages"]: [{ role: "user", content: "Your task is to create a detailed summary of the conversation so far" }] };
    const compact = await request("child-a", compactBody);
    await onResponse({}, { ...compact, success: true });
    const summaryBody = { ...body, [protocol === "responses" ? "input" : "messages"]: [{ role: "user", content: CLAUDE_SUMMARY_PREFIX + " Child A only" }] };
    await request("child-a", summaryBody);
    const after = await listSessions(options.stateDir);
    assert.deepEqual(after.find(s => s.key === main.key), main);
    assert.deepEqual(after.find(s => s.key === sibling.key), sibling);
    const compacted = after.find(s => s.subagent === "child-a");
    assert.equal(compacted.count, 1); assert.equal(compacted.cycle, 1); assert.equal(compacted.turnLimitPending, false);
    await editSession(options.stateDir, sibling.key, "reset");
    const reset = await listSessions(options.stateDir);
    assert.deepEqual(reset.find(s => s.key === main.key), main);
    assert.deepEqual(reset.find(s => s.key === compacted.key), compacted);
    assert.equal(reset.find(s => s.key === sibling.key).count, 0);
    const nextMain = await request();
    assert.equal(nextMain.state.callCompact.trigger, false);
  });
}

test("Codex's body thread ID isolates a child even with the main session header, including summary requests", async () => {
  const options = optionsOf({ providers: ["vendor"], stateDir: await mkdtemp(join(tmpdir(), "call-compact-codex-ids-")) });
  const ctx = { agent: "codex", protocol: "responses", session: "parent", state: {}, options };
  const body = { model: "vendor/probe", input: [{ role: "user", content: "fixture" }] };
  await onRequest(body, ctx);
  const child = { ...body, client_metadata: { session_id: "parent", thread_id: "child" } };
  await onRequest(child, { ...ctx, kind: "subagent", state: {} });
  const compactCtx = { ...ctx, state: {} };
  await onRequest({ ...child, input: [{ type: "compaction_trigger" }] }, compactCtx);
  await onResponse({}, { ...compactCtx, success: true });
  const states = await listSessions(options.stateDir);
  assert.equal(states.find(s => s.role === "main").count, 1);
  assert.equal(states.find(s => s.subagent === "child").count, 0);
  assert.notEqual(counterKey("codex", identityOf(body, ctx), "vendor"), counterKey("codex", identityOf(child, ctx), "vendor"));
});

test("legacy combined records are preserved as inactive history", () => {
  const old = { version: 1, model: "vendor/probe", count: 99 };
  const view = sessionView(old, optionsOf({ providers: ["vendor"], interval: 100 }));
  assert.equal(view.status, "legacy");
  assert.equal(view.tracking, false);
});

test("an existing 101/95 Claude main record requests compaction on its first post-upgrade call", async () => {
  const options = optionsOf({ interval: 95, providers: ["vendor"], stateDir: await mkdtemp(join(tmpdir(), "call-compact-main-upgrade-")) });
  const ctx = { agent: "claude-desktop", session: "family", protocol: "responses", model: "vendor/probe", canPromptClaude: true, options, state: {} };
  const body = { input: [{ role: "user", content: "continue" }] };
  await countRequest(body, ctx);
  const [first] = await listSessions(options.stateDir);
  await updateSession(options.stateDir, first.key, row => ({ ...row, count: 101, totalRequests: 101, signals: 7, cycleSignals: 7 }));
  const next = { ...ctx, state: {} };
  await countRequest(body, next);
  assert.equal(next.state.callCompact.kind, "threshold-prompt");
  const [due] = await listSessions(options.stateDir);
  assert.equal(due.count, 101);
  assert.equal(due.totalRequests, 101);
  assert.equal(due.events.at(-1).count, 101);
  const resumed = { ...ctx, state: {} };
  await countRequest({ input: [{ role: "user", content: CLAUDE_SUMMARY_PREFIX + " retained marker" }] }, resumed);
  assert.equal(resumed.state.callCompact.trigger, false);
  const [fresh] = await listSessions(options.stateDir);
  assert.equal(fresh.cycle, 1);
  assert.equal(fresh.count, 1);
});

test("upstream-only mode keeps old above-threshold counts and waits for the vendor's specific error", async () => {
  const options = optionsOf({ interval: 95, triggerOnInterval: false, providers: ["vendor"], stateDir: await mkdtemp(join(tmpdir(), "call-compact-upstream-only-")) });
  const ctx = { agent: "claude-desktop", protocol: "responses", session: "family", model: "vendor/probe", canPromptClaude: true, options };
  const ask = async (subagent, text = "ordinary") => {
    const current = { ...ctx, subagent, state: {} };
    await countRequest({ input: [{ role: "user", content: text }] }, current);
    return current;
  };
  await ask(""); await ask("child");
  for (const r of await listSessions(options.stateDir)) {
    await updateSession(options.stateDir, r.key, row => ({ ...row, count: 101, totalRequests: 101, signals: 7, cycleSignals: 7, compactionStage: "requested", thresholdPromptCycle: 0 }));
  }
  for (const subagent of ["", "child"]) {
    const x = await ask(subagent);
    assert.equal(x.state.callCompact.trigger, false);
    assert.equal(x.state.callCompact.allowRecovery, true);
    await onResponse({ usage: { input_tokens: 31 } }, { ...x, success: true });
  }
  for (const row of await listSessions(options.stateDir)) {
    assert.equal(row.count, 102); assert.equal(row.signals, 7);
    assert.equal(sessionView(row, options).status, "counting");
    assert.equal(sessionView(row, options).remaining, null);
  }
  const limited = await ask("");
  await onResponse({ error: { code: "session_turn_limit_exceeded" } }, { ...limited, success: false });
  const summary = await ask("", "Your task is to create a detailed summary of the conversation so far");
  await onResponse({ error: { code: "session_turn_limit_exceeded" } }, { ...summary, success: false });
  const rows = await listSessions(options.stateDir), main = rows.find(r=>r.role === "main");
  assert.equal(main.cycle, 0); assert.equal(main.count, 103);
  assert.equal(main.events.at(-1).reason, "turn-limit");
  assert.equal(sessionView(main, options).status, "error");
  assert.equal(rows.find(r=>r.role === "subagent").turnLimitErrors || 0, 0);
});

test("main and child Claude retries stay local at their own thresholds until each installs a summary", async () => {
  const options = optionsOf({ providers: ["vendor"], interval: 2, stateDir: await mkdtemp(join(tmpdir(), "call-compact-child-prompt-")) });
  const request = async (text, child = "child") => {
    const ctx = { agent: "claude-desktop", protocol: "anthropic", session: "family", model: "vendor/probe", subagent: child, canPromptClaude: true, options, state: {} };
    await countRequest({ messages: [{ role: "user", content: text }] }, ctx);
    return ctx;
  };
  await request("ordinary");
  await request("ordinary");
  const retry = await Promise.all([request("ordinary"), request("ordinary")]);
  assert.ok(retry.every(ctx => ctx.state.callCompact.kind === "threshold-prompt"));
  let [row] = await listSessions(options.stateDir);
  assert.equal(row.count, 2);
  assert.equal(row.signals, 1);
  assert.equal(row.turnLimitErrors || 0, 0);
  const summary = await request("Your task is to create a detailed summary of the conversation so far");
  assert.equal(summary.state.callCompact.kind, "compaction");
  await onResponse({ error: { code: "session_turn_limit_exceeded" } }, { ...summary, success: false });
  [row] = await listSessions(options.stateDir);
  assert.equal(row.events.at(-1).reason, "turn-limit");
  assert.equal(row.count, 2);
  assert.equal((await request("old history")).state.callCompact.kind, "threshold-prompt");
  const retrySummary = await request("Your task is to create a detailed summary of the conversation so far");
  await onResponse({}, { ...retrySummary, success: true });
  const checkpoint = CLAUDE_SUMMARY_PREFIX + " Child summary";
  await request(checkpoint);
  await request(checkpoint);
  assert.equal((await request(checkpoint)).state.callCompact.kind, "threshold-prompt");
  for (let n = 0; n < 2; n++) assert.equal((await request("ordinary", "")).state.callCompact.trigger, false);
  assert.equal((await request("ordinary", "")).state.callCompact.kind, "threshold-prompt");
  const rows = await listSessions(options.stateDir);
  assert.equal(rows.find(s => s.role === "main").cycle, 0);
  assert.equal(rows.find(s => s.role === "subagent").cycle, 1);
});
