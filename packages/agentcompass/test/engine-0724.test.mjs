/**
 * Rules of AgentCompass v0.7.14 to v0.7.24 that the port carries, one test each (the parity grids cover the winners).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { rankCandidates, selectBestRoute, sessionProfile } from "../src/allocator.js";
import { fiveAxisContinuityValue } from "../src/axis-scores.js";
import { compareOrder } from "../src/candidate-ranking.js";
import { SessionContinuityStore } from "../src/continuity.js";
import * as hooks from "../src/hooks.js";
import { handleSystemOneRequest } from "../src/index.js";
import * as middleware from "../src/middleware.js";
import { healthFactor, windowWeight } from "../src/quota-economy.js";
import { clearQuotasCache, loadLiveQuotas } from "../src/quota-loader.js";
import { isModelQuotaExhausted, listQuotaAccounts, normalizeQuotaSnapshot } from "../src/quota.js";
import { profile } from "./profile.mjs";

const REMOTE_RUNNER = "dot"; // a catalogue row with `excluded_when: local_only`: it runs on a computer of its own

const reasonsOf = (raw, options = {}) => {
  const row = rankCandidates(raw, { candidateModels: [REMOTE_RUNNER, "gpt-6.1-sol:high"], ...options }).allCandidates.find((c) => c.model === REMOTE_RUNNER);
  assert.ok(row, "the remote runner is a candidate of the pool");
  return row.excluded;
};

test("a task whose profile says it needs the repository's files is kept off a runner on a computer of its own, unless files are sent with it", () => {
  const needing = reasonsOf({ profile: profile({ needs_repo_files: true }) });
  assert.ok(needing.some((r) => /needs the repository's files/.test(r)), needing.join(" | "));
  // files sent with the brief reach the runner: the same profile is not excluded for that reason
  const sent = reasonsOf({ profile: profile({ needs_repo_files: true }), needs: { file_transfer: true } });
  assert.equal(sent.some((r) => /needs the repository's files/.test(r)), false, sent.join(" | "));
  // a task that does not need the files keeps the runner
  const plain = reasonsOf({ profile: profile({ needs_repo_files: false }) });
  assert.equal(plain.some((r) => /needs the repository's files/.test(r)), false, plain.join(" | "));
});

test("a held session's profile fallback carries needs_repo_files, so a hold is judged on a valid profile", () => {
  assert.equal(sessionProfile({ profile: { needs_repo_files: true } }).needs_repo_files, true);
  assert.equal(sessionProfile({}).needs_repo_files, false);
});

// ------------------------------------------------------------------------------------------------ the quota economy and the order

test("a window's health factor is (time left / (time left + room))^2, one with no room to spend, and falls as the room grows", () => {
  assert.equal(healthFactor(10, 0), 1);
  assert.ok(Math.abs(healthFactor(10, 5) - (10 / 15) ** 2) < 1e-12, "the squared share of time left");
  assert.ok(healthFactor(10, 30) < healthFactor(10, 5), "more room lowers the factor");
  assert.ok(healthFactor(10, 5) < healthFactor(10, 0));
});

test("a declared window weight scales the quota a model spends; an undeclared weight is one", () => {
  const spec = { quota_weights: { "gemini-4-carbon": { "gemini-5h": 3 }, "gemini-4-neon": { "*": 2 } } };
  assert.equal(windowWeight(spec, "gemini-5h", "gemini-4-carbon"), 3);
  assert.equal(windowWeight(spec, "gemini-weekly", "gemini-4-carbon"), 1, "a window the model declares no weight for");
  assert.equal(windowWeight(spec, "gemini-weekly", "gemini-4-neon"), 2, "the model's wildcard weight");
  assert.equal(windowWeight({}, "gemini-5h", "gemini-4-carbon"), 1);
});

test("continuity is the demand-weighted mean over the categories the task demands", () => {
  const targets = {
    coding: { continuity: 0.6, levels: { 2: { target: 0.5 } } },
    creativity: { continuity: 0.2, levels: { 1: { target: 0.3 } } },
  };
  const value = fiveAxisContinuityValue({ creativity: 0, coding: 2, aesthetics: 0, tool_operation: 0 }, targets);
  assert.ok(Math.abs(value - 0.6) < 1e-12, "only coding is demanded: its continuity");
  const mixed = fiveAxisContinuityValue({ creativity: 1, coding: 2, aesthetics: 0, tool_operation: 0 }, targets);
  assert.ok(Math.abs(mixed - (2 * 0.6 + 1 * 0.2) / 3) < 1e-12, "weighted by the demand levels");
});

const order = (over = {}) => ({
  score: 1,
  available_in_hours: 0,
  duration_hours: 1,
  expected_usd: 1,
  unmetered: false,
  components: { pace_slack: 0, five_axis_level: 0, harness_place: 0 },
  ...over,
});

test("at equal net score the order goes: the sooner start, an unmetered route, the larger pace slack, the faster completion", () => {
  assert.ok(compareOrder(order(), order({ available_in_hours: 2 })) < 0, "a start now before a wait");
  assert.ok(compareOrder(order({ unmetered: true }), order()) < 0, "unmetered before metered");
  const roomy = order({ components: { pace_slack: 0.4, five_axis_level: 0, harness_place: 0 } });
  const tight = order({ components: { pace_slack: 0.1, five_axis_level: 0, harness_place: 0 } });
  assert.ok(compareOrder(roomy, tight) < 0, "more pace slack first");
  assert.ok(compareOrder(order({ duration_hours: 0.5 }), order()) < 0, "faster completion first");
  assert.ok(compareOrder(order({ score: 2 }), order({ available_in_hours: 0, unmetered: true })) < 0, "net score decides before anything");
});

// ------------------------------------------------------------------------------------------------ what the gateway's readings say

const NOW = Date.parse("2026-11-07T00:00:00Z");

test("a bundle the host pins is the only one that runs; a task's own pinned_bundle is the plan's preference", () => {
  const quotas = { "claude/a": { plan: "max", windows: [{ name: "7 days", used: 100, resetHours: 100 }] } };
  const options = { candidateModels: ["claude-opus-5-5:high", "gpt-6.1-sol:high"], quotas, now: NOW };
  const pinned = selectBestRoute(profile(), { ...options, pinnedBundle: "claude-opus-5-5:high" });
  assert.equal(pinned.ok, false, pinned.targetModel);
  const preferred = selectBestRoute({ profile: profile(), pinned_bundle: "claude-opus-5-5:high" }, options);
  assert.equal(preferred.targetModel, "gpt-6.1-sol");
});

test("a failing account's reading with no reset says nothing: it cannot prove the current cycle", () => {
  const quotas = { "antigravity/a": { plan: "ultra5", error: "read failed", last_success_at: new Date(NOW - 3600000).toISOString(), windows: [{ name: "gemini-weekly", used: 0 }, { name: "gemini-5h", used: 0 }] } };
  const [row] = rankCandidates(profile(), { candidateModels: ["gemini-3.8-flash-high"], quotas, now: NOW }).allCandidates;
  assert.ok(row.excluded.some((r) => r.includes("quota reading unavailable")), row.excluded.join(" | "));
});

test("a window whose reset has passed does not break a session hold as used up", () => {
  const reading = (resetHours) => ({ "claude/a": { plan: "max", windows: [{ name: "7 days", used: 100, resetHours }] } });
  assert.equal(isModelQuotaExhausted("claude-opus-5-5", reading(10), undefined, NOW), true);
  assert.equal(isModelQuotaExhausted("claude-opus-5-5", reading(-1), undefined, NOW), false);
});

// ------------------------------------------------------------------------------------------------ the gateway boundary

const AT = Date.parse("2026-12-23T07:00:00Z");
const inHours = (hours) => new Date(AT + hours * 3600e3).toISOString();
const OPUS = "claude-opus-5-5:high";
const SONNET = "claude-sonnet-5-5:high";
const OTHER = "gpt-6.1-sol:high";
const ENTRIES = { middleware, hooks };

const quiet = async (fn) => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
};

/** One `onRequest` as the gateway makes it: what was sent (`sent` null when nothing was), and the recorded decision. */
const ask = (entry, options, extra = {}, { store = new SessionContinuityStore(), turn = 1, provider = null } = {}) =>
  quiet(async () => {
    const messages = [{ role: "user", content: "one" }];
    if (turn > 1) messages.push({ role: "assistant", content: "a" }, { role: "user", content: "two" });
    const body = { model: "agentcompass", session_id: "s", messages, ...extra };
    const ctx = { options: { now: AT, ...options, continuityStore: store }, reject: (status, message) => ({ status, message }), state: {} };
    const answer = await ENTRIES[entry].onRequest(body, ctx);
    if (provider) middleware.onProvider(body, { ...ctx, provider, state: ctx.state });
    const decision = ctx.state.agentcompass ?? {};
    const blocked = ctx.state.routeBlocked ?? (answer?.status ? { error: decision.error } : null);
    // the hooks leave the model name for the provider hook: the carried route is what they send
    const sent = blocked ? null : (ctx.state.route?.targetModel ?? decision.targetModel ?? body.model);
    return { sent, effort: ctx.state.route?.targetEffort, blocked, message: answer?.message, waitFor: decision.wait_for ?? ctx.state.routeBlocked?.wait_for, held: decision.continuation?.held, why: decision.continuation?.why };
  });

const systemOne = (options, task) =>
  quiet(async () => (await handleSystemOneRequest({ state: { message: "x", task }, questions: { effort: {} } }, { ...options, now: AT, continuityStore: new SessionContinuityStore() })).agentcompass);

const spentFiveHours = { "claude/a": { plan: "max5", windows: [{ name: "5 hours", used: 100, resetHours: 2 }, { name: "7 days", used: 20, resetHours: 100 }] } };
const seats = (fiveHours, sevenDays) => ({
  "claude/a": {
    plan: "max5",
    windows: [
      { name: "5 hours", members: [{ used: fiveHours[0], resetHours: 2 }, { used: fiveHours[1], resetHours: 3 }] },
      { name: "7 days", members: [{ used: sevenDays[0], resetHours: 100 }, { used: sevenDays[1], resetHours: 20 }] },
    ],
  },
});

test("a held session is not sent into a pool with no free seat, and one that is only dearer now stays held", async () => {
  const options = { candidateModels: [OPUS], affinityMode: "strict" };
  const healthy = seats([10, 20], [20, 20]);
  const dearer = seats([60, 70], [70, 70]);
  const crossed = seats([100, 20], [20, 100]); // each window has room somewhere, no member has room in both
  const cold = await ask("middleware", { ...options, quotas: crossed }, { profile: profile() });
  assert.equal(cold.sent, null, "a fresh session finds no seat");
  const store = new SessionContinuityStore();
  await ask("middleware", { ...options, quotas: healthy }, { profile: profile() }, { store });
  const kept = await ask("middleware", { ...options, quotas: dearer }, { profile: profile() }, { store, turn: 2 });
  assert.equal(kept.held, true);
  const refused = await ask("middleware", { ...options, quotas: crossed }, { profile: profile() }, { store, turn: 2 });
  assert.equal(refused.sent, null);
  assert.equal(refused.why, "quota_exhausted");
  assert.equal(refused.waitFor.hours, 2);
});

test("a held route passes the current task's hard gates, and a request with no profile keeps the hold", async () => {
  for (const entry of Object.keys(ENTRIES)) {
    const options = { candidateModels: ["dot:high"], affinityMode: "strict" };
    const plain = { profile: profile({ needs_repo_files: false }) };
    const needing = { profile: profile({ needs_repo_files: true }) };
    assert.equal((await ask(entry, options, needing)).sent, null, `${entry}: cold`);
    for (const [label, second, sends] of [["same task", plain, true], ["no profile", {}, true], ["needs the files", needing, false]]) {
      const store = new SessionContinuityStore();
      await ask(entry, options, plain, { store });
      const turn = await ask(entry, options, second, { store, turn: 2 });
      assert.equal(turn.sent !== null, sends, `${entry}: ${label}`);
    }
    // a supplied profile is validated before the hold: an invalid one is not sent on the held route
    const store = new SessionContinuityStore();
    await ask(entry, options, plain, { store });
    const invalid = profile();
    delete invalid.needs_repo_files;
    const turn = await ask(entry, options, { profile: invalid }, { store, turn: 2 });
    assert.equal(turn.held, undefined, `${entry}: invalid profile`);
    assert.notEqual(turn.sent, "dot", `${entry}: invalid profile`);
  }
});

test("a task's own pinned_bundle is a preference at the gateway and only the host's pin is hard", async () => {
  const pool = { candidateModels: [OPUS, OTHER], quotas: spentFiveHours };
  const task = { profile: profile(), task: { pinned_bundle: OPUS } };
  for (const entry of Object.keys(ENTRIES)) {
    assert.equal((await ask(entry, pool, task)).sent?.startsWith("gpt-6.1-sol"), true, `${entry}: cold`);
    assert.equal((await ask(entry, { ...pool, constraintBundle: OPUS }, { profile: profile() })).sent, null, `${entry}: host pin`);
    const store = new SessionContinuityStore();
    await ask(entry, pool, task, { store });
    assert.equal((await ask(entry, pool, task, { store, turn: 2 })).sent?.startsWith("gpt-6.1-sol"), true, `${entry}: held`);
  }
  const answer = await systemOne(pool, { profile: profile(), pinned_bundle: OPUS });
  assert.equal(answer.targetModel, "gpt-6.1-sol", "/v1/systemone");
});

test("a task's files and waiting time reach the ranking, and a choice that needs a wait is refused with wait_for", async () => {
  const files = { candidateModels: ["dot:high"] };
  const sending = { profile: profile({ needs_repo_files: true }), task: { needs: { file_transfer: true } } };
  const waiting = { candidateModels: [OPUS], quotas: spentFiveHours };
  for (const entry of Object.keys(ENTRIES)) {
    const sentFiles = await ask(entry, files, sending);
    assert.equal(sentFiles.sent?.startsWith("dot"), true, `${entry}: files sent ${JSON.stringify(sentFiles)}`);
    const store = new SessionContinuityStore();
    for (const turn of [1, 2]) {
      const refused = await ask(entry, waiting, { profile: profile(), task: { can_wait_hours: 4 } }, { store, turn });
      assert.equal(refused.sent, null, `${entry} turn ${turn}`);
      assert.equal(refused.blocked.error, "wait_required", `${entry} turn ${turn}`);
      assert.equal(refused.waitFor.hours, 2, `${entry} turn ${turn}`);
    }
  }
  // a preset's own list is routed again in `onProvider`, on the same task
  const listed = { candidateModels: ["dot:high"], modelsByProvider: { preset: ["dot:max"] } };
  for (const turn of [1, 2]) {
    const again = await ask("middleware", listed, sending, { turn, provider: { id: "preset" } });
    assert.equal(again.effort, "max", `provider route, turn ${turn}: ${JSON.stringify(again)}`);
  }
  assert.equal((await systemOne(files, { profile: sending.profile, ...sending.task })).targetModel, "dot");
  const answer = await systemOne(waiting, { profile: profile(), can_wait_hours: 4 });
  assert.equal(answer.targetModel, null);
  assert.equal(answer.error, "wait_required");
  assert.equal(answer.wait_for.hours, 2);
});

// ------------------------------------------------------------------------------------------------ Magpie's own snapshot

const BASE = [{ name: "5 hours", used: 20, resetsAt: inHours(3) }, { name: "7 days", used: 40, resetsAt: inHours(90) }];
/** An entry of Magpie's quotas.json */
const snapshot = (windows, { at = inHours(-0.05), spans, ...quota } = {}) => ({
  "claude/me": { at, ...(spans ? { spans } : {}), quota: { provider: "claude", plan: "Max 5x", user: "me", windows, ...quota } },
});
const routed = (quotas) => {
  const answer = selectBestRoute(profile({ primary_level: 3 }), { candidateModels: [OPUS, SONNET], quotas, now: AT });
  return { models: answer.topCandidates.map((c) => c.model).sort(), excluded: (answer.excluded || []).join(" | ") };
};
const BOTH = ["claude-opus-5-5", "claude-sonnet-5-5"];

test("a window Magpie sets aside, or one that is only text, does not stop the account", () => {
  for (const window of [{ name: "Extra usage", used: 100, text: true, display: "In use" }, { name: "Usage credits", used: 100, aside: true, extra: true }]) {
    assert.deepEqual(routed(snapshot([...BASE, window])).models, BOTH, window.name);
  }
  assert.deepEqual(routed(snapshot([{ ...BASE[0], used: 100 }, BASE[1]])).models, [], "a window that counts does");
});

test("a window that counts some models binds those models only", () => {
  const used = (window, span) => routed(snapshot([...BASE, { used: 100, resetsAt: inHours(90), ...window }], { spans: [{}, {}, span] }));
  for (const [window, span] of [
    [{ name: "7 days · Opus" }, { model: "opus" }],
    [{ name: "7 days · Opus" }, {}], // Claude's own per-model window, where only the name says it
    [{ name: "Weekly cap" }, { models: ["claude-opus-5-5"] }],
    [{ name: "Weekly cap" }, { notModels: ["claude-sonnet-5-5"] }],
  ]) {
    const answer = used(window, span);
    assert.deepEqual(answer.models, ["claude-sonnet-5-5"], JSON.stringify([window, span]));
    assert.match(answer.excluded, /claude-opus-5-5/);
  }
});

test("a window not read since its reset is a passed reset, not an unused window", () => {
  // the window the route's quota is read from: a five-hour window with a passed reset is not one
  const readFrom = (window) =>
    selectBestRoute(profile({ primary_level: 3 }), { candidateModels: [OPUS], quotas: snapshot([{ name: "5 hours", used: 0, ...window }, BASE[1]]), now: AT }).topCandidates[0].quota.window;
  assert.equal(readFrom({ resetsAt: inHours(3) }), "five_hour");
  assert.equal(readFrom({ resetsAt: inHours(-2) }), "seven_day");
  assert.equal(readFrom({ notReadSince: inHours(-2) }), "seven_day");
});

test("a reading's age is asOf, else readAt, else the entry's at", () => {
  const state = (extra) => listQuotaAccounts(snapshot(BASE, extra), AT)[0].state;
  const old = inHours(-30);
  const fresh = inHours(-0.05);
  assert.equal(state({ at: old }), "usage_failing");
  assert.equal(state({ at: old, readAt: fresh }), "ready");
  assert.equal(state({ at: fresh, readAt: old }), "usage_failing");
  assert.equal(state({ at: fresh, readAt: fresh, asOf: old }), "usage_failing");
  assert.equal(state({ at: old, readAt: old, asOf: fresh }), "ready");
});

test("until with renew off is when the subscription ends; with auto or no renew it is not", () => {
  const until = inHours(0.1);
  const off = routed(snapshot(BASE, { until, renew: "off" }));
  assert.deepEqual(off.models, []);
  assert.match(off.excluded, /subscription ends/);
  for (const renew of ["auto", undefined]) assert.deepEqual(routed(snapshot(BASE, { until, renew })).models, BOTH, String(renew));
});

test("the accounts of one vendor in a /v1/magpie/quotas answer stay apart, and a saved answer keeps them when the file fails", async () => {
  const data = ["one", "two"].map((user) => ({ provider: "claude", name: "Claude", kind: "subscription", plan: "Max 5x", user, readAt: inHours(-0.05), windows: BASE }));
  assert.deepEqual(listQuotaAccounts({ object: "list", data }, AT).map((a) => a.key), ["claude/one", "claude/two"]);
  const dir = mkdtempSync(join(tmpdir(), "quotas-"));
  try {
    const quotasPath = join(dir, "quotas.json");
    clearQuotasCache();
    writeFileSync(quotasPath, JSON.stringify({ object: "list", data }));
    assert.equal(normalizeQuotaSnapshot(loadLiveQuotas({ quotasPath }, AT), AT).length, 2);
    writeFileSync(quotasPath, "{ broken");
    const after = await quiet(() => loadLiveQuotas({ quotasPath }, AT));
    assert.deepEqual(listQuotaAccounts(after, AT).map((a) => a.key).sort(), ["claude/one", "claude/two", "pool/quotas"]);
  } finally {
    clearQuotasCache();
    rmSync(dir, { recursive: true, force: true });
  }
});
