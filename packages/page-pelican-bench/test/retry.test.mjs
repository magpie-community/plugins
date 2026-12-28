import assert from "node:assert/strict";
import test from "node:test";
import { loopbackFetch } from "../lib/loopback.mjs";
import { startServer } from "../lib/server.mjs";

const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>';
const models = ["a", "b", "c"].map((id) => ({ id: `mock/${id}`, name: id, provider: "Mock" }));
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const options = (patch = {}) => ({ models: models.map((model) => model.id), prompt: "original question", concurrency: 1, timeoutMs: 60_000, ...patch });

async function fixture(t, generate, overrides = {}) {
  const info = await startServer({ port: 0, gateway: { listModels: async () => models, generate }, ...overrides });
  t.after(() => info.close());
  const base = `http://127.0.0.1:${info.port}`;
  const token = (await (await loopbackFetch(base)).text()).match(/name="pelican-token" content="([a-f0-9]{64})"/)?.[1];
  assert.ok(token);
  const api = (path, data) => loopbackFetch(`${base}/api/${path}`, { headers: { "x-pelican-token": token,
    ...(data !== undefined ? { "content-type": "application/json" } : {}) },
    ...(data !== undefined ? { method: "POST", body: JSON.stringify(data) } : {}) });
  const state = async () => (await api("state")).json();
  const finish = async () => {
    for (let n = 0; n < 30; n++) {
      const current = await state();
      if (!current.running) return current;
    }
    assert.fail("mock round must settle without waiting on real models or wall time");
  };
  return { base, api, state, finish };
}

test("retry merges only selected failed rows, preserves job/success preview and original parameters", async (t) => {
  const calls = [];
  const gate = deferred();
  let retrying = false;
  let active = 0;
  let maxActive = 0;
  const { api, base, state, finish } = await fixture(t, async ({ model, prompt }) => {
    calls.push({ id: model.id, prompt });
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      if (retrying) await gate.promise;
      else if (model.id !== models[0].id) throw new Error(`failed ${model.id}`);
      return { text: svg };
    } finally { active--; }
  });
  assert.equal((await api("run", options())).status, 202);
  const initial = await finish();
  assert.equal(initial.source, "manual");
  assert.deepEqual(initial.records.map((row) => row.attempt), [1, 1, 1]);
  const successPreview = initial.records[0].previewId;
  assert.match(successPreview, /^[a-f0-9]{48}$/);
  retrying = true;
  // Extra UI fields cannot change this round's original execution parameters.
  const response = await api("retry", { job: initial.id, indices: [2, 1], prompt: "tampered", concurrency: 8, timeoutMs: 3_600_000 });
  assert.equal(response.status, 202);
  const during = await state();
  assert.equal(during.id, initial.id);
  assert.equal(during.source, "retry");
  assert.equal(during.records.length, 3);
  assert.equal(during.running, true);
  assert.equal(during.records[0].previewId, successPreview);
  assert.deepEqual(during.records.map((row) => row.attempt), [1, 2, 2]);
  assert.equal(during.records[1].status, "queued");
  assert.equal(during.records[2].status, "running");
  assert.equal(during.records[1].outputLength, 0);
  assert.equal(during.records[2].previewId, null);
  assert.equal((await api(`output?job=${initial.id}&index=0`)).status, 200);
  assert.equal((await loopbackFetch(`${base}/preview/${successPreview}/payload`)).status, 200);
  assert.equal((await api("retry", { job: initial.id, indices: [1] })).status, 409);
  assert.equal((await api("run", options())).status, 409);
  gate.resolve();
  const final = await finish();
  assert.equal(final.id, initial.id);
  assert.equal(final.source, "retry");
  assert.ok(final.records.every((row) => row.status === "completed"));
  assert.equal(final.records[0].previewId, successPreview);
  assert.equal(maxActive, 1, "retry preserves the original concurrency=1");
  assert.deepEqual(calls.map((call) => call.id), [models[0].id, models[1].id, models[2].id, models[2].id, models[1].id]);
  assert.ok(calls.every((call) => call.prompt === "original question"));
  assert.equal(final.records[0].output, undefined);
  assert.equal((await (await api(`output?job=${initial.id}&index=2`)).json()).output, svg);
});

test("retry rejects stale jobs, malformed/duplicate indices, successful rows and concurrent double clicks", async (t) => {
  let calls = 0;
  let block = false;
  const gate = deferred();
  const { api, finish } = await fixture(t, async ({ model }) => {
    calls++;
    if (block) await gate.promise;
    if (model.id !== models[0].id) throw new Error("failure");
    return { text: svg };
  });
  await api("run", options());
  const first = await finish();
  assert.equal((await api("retry", { job: "stale", indices: [1] })).status, 409);
  for (const indices of [[], [-1], [3], [1.1], ["1"], [1, 1], [0], [1, 0], null]) {
    assert.equal((await api("retry", { job: first.id, indices })).status, 400);
  }
  assert.equal(calls, 3);
  block = true;
  const responses = await Promise.all([api("retry", { job: first.id, indices: [1] }), api("retry", { job: first.id, indices: [1] })]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [202, 409]);
  assert.equal(calls, 4);
  gate.resolve();
  const retried = await finish();
  assert.equal(retried.records[1].attempt, 2);
  assert.equal(retried.records[2].attempt, 1);
  await api("run", options({ models: [models[0].id] }));
  await finish();
  assert.equal((await api("retry", { job: first.id, indices: [1] })).status, 409);
});

test("no-artwork and cancelled rows can be retried, with failed outputs replaced", async (t) => {
  let phase = "invalid";
  let calls = 0;
  const { api, finish } = await fixture(t, async () => {
    calls++;
    if (phase === "invalid") return { text: "plain text, not artwork" };
    if (phase === "blocked") return new Promise(() => {});
    return { text: svg };
  });
  await api("run", options({ models: [models[0].id] }));
  let initial = await finish();
  assert.equal(initial.records[0].status, "no-artwork");
  phase = "good";
  assert.equal((await api("retry", { job: initial.id, indices: [0] })).status, 202);
  let final = await finish();
  assert.equal(final.records[0].status, "completed");
  assert.equal(final.records[0].attempt, 2);
  assert.equal((await (await api(`output?job=${initial.id}&index=0`)).json()).output, svg);
  phase = "blocked";
  await api("run", options());
  await api("cancel", {});
  initial = await finish();
  assert.deepEqual(initial.records.map((row) => row.status), ["cancelled", "cancelled", "cancelled"]);
  const priorCalls = calls;
  phase = "good";
  await api("retry", { job: initial.id, indices: [1] });
  final = await finish();
  assert.equal(calls, priorCalls + 1);
  assert.deepEqual(final.records.map((row) => row.status), ["cancelled", "completed", "cancelled"]);
  assert.deepEqual(final.records.map((row) => row.attempt), [1, 2, 1]);
});

test("timeout rows can retry with the exact original timeout and no automatic retry", async (t) => {
  let calls = 0;
  const deadlines = [];
  const originalTimeout = globalThis.setTimeout;
  const { api, finish } = await fixture(t, async () => {
    calls++;
    return calls === 1 ? new Promise(() => {}) : { text: svg };
  });
  t.mock.method(globalThis, "setTimeout", (fn, delay, ...args) => {
    if (delay === 60_000) deadlines.push(fn);
    return originalTimeout(fn, delay, ...args);
  });
  await api("run", options({ models: [models[0].id] }));
  assert.equal(deadlines.length, 1);
  deadlines[0](); // Fire only the model deadline; no real-minute wait.
  const timedOut = await finish();
  assert.equal(timedOut.records[0].status, "timeout");
  assert.equal(calls, 1);
  await api("retry", { job: timedOut.id, indices: [0], timeoutMs: 3_600_000 });
  const final = await finish();
  assert.equal(final.records[0].status, "completed");
  assert.equal(final.records[0].attempt, 2);
  assert.equal(deadlines.length, 2, "retry ignores altered timeout fields and reuses 60,000ms");
  assert.equal(calls, 2);
});

test("run requests racing across asynchronous catalog reads cannot replace active jobs", async (t) => {
  const catalog = deferred();
  const generation = deferred();
  let calls = 0;
  const { api, finish } = await fixture(t, async () => { calls++; await generation.promise; return { text: svg }; },
    { gateway: { listModels: async () => { await catalog.promise; return models; },
      generate: async () => { calls++; await generation.promise; return { text: svg }; } } });
  const first = api("run", options({ models: [models[0].id] }));
  const second = api("run", options({ models: [models[1].id] }));
  catalog.resolve();
  const responses = await Promise.all([first, second]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [202, 409]);
  assert.equal(calls, 1);
  generation.resolve();
  await finish();
});
