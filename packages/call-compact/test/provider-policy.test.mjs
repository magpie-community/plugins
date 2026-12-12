import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { optionsOf, modelIsSelected } from "../src/options.mjs";
import { providersOf } from "../src/catalog.mjs";
import { onRequest, onResponse } from "../src/counter.hooks.mjs";
import { listSessions } from "../src/store.mjs";
import { BRIDGE } from "../src/bridge.js";
import * as middleware from "../src/trigger.middleware.js";
import { codexCompactionSignal } from "../src/turn-limit.js";
import { CLAUDE_SUMMARY_PREFIX } from "../src/protocol.mjs";

test("provider selection has no fixed vendor and migrates explicit legacy prefixes", () => {
  assert.deepEqual(optionsOf().providers, []);
  assert.deepEqual(optionsOf().modelPrefixes, []);
  const legacy = optionsOf({ modelPrefixes: ["vendor-a/", "router/specific-"] });
  assert.deepEqual(legacy.providers, ["vendor-a"]);
  assert.deepEqual(legacy.modelPrefixes, ["router/specific-"]);
  const options = optionsOf({ providers: ["vendor-b"] });
  assert.equal(modelIsSelected("vendor-b/model", options), true);
  assert.equal(modelIsSelected("vendor-b-other/model", options), false);
  assert.equal(modelIsSelected("vendor-a/model", options), false);
  for (const providers of ["vendor-a", ["vendor-a/"], [""]]) assert.throws(() => optionsOf({ providers }), /providers/);
});

test("the selector uses request namespaces, keeping routing groups separate from owned_by", () => {
  const providers = providersOf([
    { id: "auto/model", owned_by: "vendor-a", magpie_label: "Model · routing group" },
    { id: "vendor-a/model", owned_by: "vendor-a" },
    { id: "vendor-a/other", owned_by: "vendor-a" },
    { id: "vendor-b/model", owned_by: "vendor-b" },
  ]);
  assert.deepEqual(providers, [{ id: "vendor-a", models: 2, group: false }, { id: "vendor-b", models: 1, group: false }, { id: "auto", models: 1, group: true }]);
});

test("a child without its independent identity never increments the main counter", async () => {
  const options = { providers: ["vendor-b"], interval: 3, stateDir: await mkdtemp(join(tmpdir(), "call-compact-child-")) };
  const ctx = { agent: "claude-desktop", protocol: "anthropic", session: "same-session", state: {}, options };
  const body = { model: "vendor-b/model", messages: [{ role: "user", content: "fixture" }] };
  await onRequest(body, ctx);
  const child = await onRequest(body, { ...ctx, kind: "subagent", state: {} });
  assert.equal(child, undefined);
  const [state] = await listSessions(options.stateDir);
  assert.equal(state.count, 1);
  assert.equal(state.provider, "vendor-b");
  assert.equal((await listSessions(options.stateDir)).length, 1);
});

test("requests without a session identity leave a privacy-safe diagnostic", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "call-compact-unbound-"));
  const options = { providers: ["vendor-b"], stateDir };
  const ctx = { agent: "codex", protocol: "responses", model: "vendor-b/model", state: {}, options };

  await onRequest({ model: "vendor-b/model", input: [{ role: "user", content: "private fixture" }] }, ctx);

  const files = await readdir(join(stateDir, "logs"));
  const log = (await Promise.all(files.map(file => readFile(join(stateDir, "logs", file), "utf8")))).join("");
  const [entry] = log.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(entry.type, "unbound");
  assert.equal(entry.agent, "codex");
  assert.equal(entry.protocol, "responses");
  assert.equal(entry.session, undefined);
  assert.equal(log.includes("private fixture"), false);
  assert.equal((await listSessions(stateDir)).length, 0);
});

test("revisiting an already seen summary does not reset a counter again", async () => {
  const options = { providers: ["vendor-b"], stateDir: await mkdtemp(join(tmpdir(), "call-compact-shared-")) };
  const ctx = { agent: "claude", protocol: "anthropic", session: "shared", state: {}, options };
  const ask = text => onRequest({ model: "vendor-b/model", messages: [{ role: "user", content: text }] }, { ...ctx, state: {} });
  await ask(CLAUDE_SUMMARY_PREFIX + " Parent summary");
  await ask("Child fresh prompt");
  await ask(CLAUDE_SUMMARY_PREFIX + " Child summary");
  await ask(CLAUDE_SUMMARY_PREFIX + " Parent summary");
  const [state] = await listSessions(options.stateDir);
  assert.equal(state.cycle, 1);
  assert.equal(state.count, 2);
});

test("an intercepted cap below the threshold sends a native continuation and stops repeating without a new summary", async () => {
  const options = { providers: ["vendor-b"], interval: 100, stateDir: await mkdtemp(join(tmpdir(), "call-compact-recover-")) };
  const ctx = { agent: "codex", protocol: "responses", session: "recover", state: {}, options };
  const body = { model: "vendor-b/model", input: [{ role: "user", content: "fixture" }] };
  const request = await onRequest(body, ctx);
  const plan = request[BRIDGE];
  assert.equal(plan.trigger, false);
  const sync = { protocol: "responses", state: { callCompact: plan } };
  const signal = middleware.onEvent({ type: "error", error: { code: "session_turn_limit_exceeded" } }, sync);
  assert.equal(signal.response.end_turn, false);
  assert.deepEqual(signal.response.output, []);
  assert.equal(signal.response.usage.input_tokens, 1000000);
  await onResponse(signal.response, { ...ctx, success: true });
  const next = await onRequest(body, { ...ctx, state: {} });
  assert.equal(next[BRIDGE].allowRecovery, false);
  const normalized = { ...codexCompactionSignal(plan), response: { id: `resp_call_compact_${plan.requestId}`, status: "completed", output: [], usage: { input_tokens: 1000000 } } };
  assert.equal(middleware.onEvent(normalized, { protocol: "responses", state: { callCompact: plan } }).response.end_turn, false);
  assert.equal(middleware.onEvent({ ...normalized, response: { ...normalized.response, id: "ordinary" } }, { protocol: "responses", state: { callCompact: plan } }), undefined);
});

test("summary-generation retries before installation preserve the original count and one cycle", async () => {
  const options = { providers: ["vendor-b"], stateDir: await mkdtemp(join(tmpdir(), "call-compact-summary-retry-")) };
  const ctx = { agent: "claude", protocol: "anthropic", session: "summary-retry", state: {}, options };
  const body = { model: "vendor-b/model", messages: [{ role: "user", content: "fixture" }] };
  await onRequest(body, { ...ctx, state: {} });
  await onRequest(body, { ...ctx, state: {} });
  for (let i = 0; i < 2; i++) {
    const attempt = { ...ctx, state: {} };
    await onRequest({ ...body, system: "You are a helpful AI assistant tasked with summarizing conversations." }, attempt);
    await onResponse({}, { ...attempt, success: true });
  }
  let [state] = await listSessions(options.stateDir);
  assert.equal(state.cycle, 1);
  assert.equal(state.pendingSummary.count, 2);
  await onRequest(body, { ...ctx, state: {} });
  [state] = await listSessions(options.stateDir);
  assert.equal(state.cycle, 0);
  assert.equal(state.count, 3);
});
