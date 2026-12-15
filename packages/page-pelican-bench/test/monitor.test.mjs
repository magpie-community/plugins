import assert from "node:assert/strict";
import test from "node:test";
import { promises as filesystem } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createServer } from "node:http";
import { loopbackFetch } from "../lib/loopback.mjs";
import { createMonitor, DEFAULT_MONITOR_CONFIG, MIN_MONITOR_INTERVAL_MS } from "../lib/monitor.mjs";
import { startServer } from "../lib/server.mjs";

const models = [{ id: "mock/a", name: "A", provider: "Mock" }, { id: "mock/b", name: "B", provider: "Mock" }];
const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
const config = (patch = {}) => ({ ...DEFAULT_MONITOR_CONFIG, models: [models[1].id], intervalMs: MIN_MONITOR_INTERVAL_MS, ...patch });
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const flush = async () => { for (let n = 0; n < 16; n++) await Promise.resolve(); };

async function temporaryDirectory(t) {
  const path = await mkdtemp(join(tmpdir(), "pelican-monitor-"));
  t.after(async () => {
    const absolute = resolve(path);
    assert.equal(dirname(absolute), resolve(tmpdir()));
    assert.ok(basename(absolute).startsWith("pelican-monitor-"));
    await rm(absolute, { recursive: true, force: true });
  });
  return path;
}

class FakeClock {
  time = 1_700_000_000_000;
  timers = new Map();
  now = () => this.time;
  setTimeout = (fn, delay) => {
    const handle = { unrefCalled: false, unref() { this.unrefCalled = true; } };
    this.timers.set(handle, { fn, due: this.time + delay });
    return handle;
  };
  clearTimeout = (handle) => { this.timers.delete(handle); };
  fire() {
    const next = [...this.timers].sort((a, b) => a[1].due - b[1].due)[0];
    assert.ok(next, "a server-side timer must be armed");
    this.timers.delete(next[0]);
    this.time = next[1].due;
    return next[1].fn();
  }
}

async function fixture(t, overrides = {}) {
  const clock = overrides.clock || new FakeClock();
  let count = 0;
  const monitor = await createMonitor({ clock, listModels: async () => models, isBusy: () => false,
    run: async (options) => ({ id: `round-${++count}`, startedAt: clock.now(), endedAt: clock.now(),
      records: options.models.map((id) => ({ model: models.find((model) => model.id === id), status: "completed", error: null })) }),
    ...overrides });
  t.after(() => monitor.close());
  return { clock, monitor, calls: () => count };
}

async function serverFixture(t, { clock = new FakeClock(), generate = async () => ({ text: svg }), ...options } = {}) {
  const info = await startServer({ port: 0, monitorClock: clock, gateway: { generate, listModels: async () => models }, ...options });
  t.after(() => info.close());
  const base = `http://127.0.0.1:${info.port}`;
  const token = (await (await loopbackFetch(base)).text()).match(/name="pelican-token" content="([a-f0-9]{64})"/)?.[1];
  assert.ok(token);
  const api = (path, data) => loopbackFetch(`${base}/api/${path}`, { headers: { "x-pelican-token": token,
    ...(data !== undefined ? { "content-type": "application/json" } : {}) },
    ...(data !== undefined ? { method: "POST", body: JSON.stringify(data) } : {}) });
  return { clock, api, info };
}

test("disabled defaults and saved disabled config never schedule or generate", async (t) => {
  const { monitor, clock, calls } = await fixture(t);
  assert.deepEqual(monitor.snapshot(), { config: DEFAULT_MONITOR_CONFIG, nextRunAt: null, running: false,
    lastError: null, skipped: 0, history: [], health: [] });
  await monitor.save(config({ models: [] }));
  await monitor.save(config());
  assert.equal(clock.timers.size, 0);
  assert.equal(calls(), 0);
});

test("enabling waits one interval, selected models only; disabling cancels future timers", async (t) => {
  const { monitor, clock, calls } = await fixture(t);
  await monitor.save(config());
  const enabled = await monitor.toggle(true);
  assert.equal(calls(), 0);
  assert.equal(enabled.nextRunAt, clock.now() + MIN_MONITOR_INTERVAL_MS);
  assert.equal([...clock.timers.keys()][0].unrefCalled, true);
  await clock.fire();
  const snapshot = monitor.snapshot();
  assert.equal(calls(), 1);
  assert.equal(snapshot.running, false);
  assert.equal(snapshot.history[0].source, "scheduled");
  assert.equal(snapshot.history[0].success, 1);
  assert.deepEqual(snapshot.history[0].results.map((row) => row.model.id), [models[1].id]);
  assert.equal(snapshot.health[0].status, "completed");
  await monitor.toggle(false);
  assert.equal(monitor.snapshot().nextRunAt, null);
  assert.equal(clock.timers.size, 0);
});

test("deferred monitor never arms until host startup, and elapsed bind deadlines move into the future", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const first = await fixture(t, { dataDir });
  await first.monitor.save(config({ enabled: true }));
  const due = first.monitor.snapshot().nextRunAt;
  await first.monitor.close();
  const clock = new FakeClock();
  const restored = await fixture(t, { dataDir, clock, deferStart: true });
  assert.equal(restored.monitor.snapshot().nextRunAt, due);
  assert.equal(clock.timers.size, 0);
  assert.equal(restored.calls(), 0);
  clock.time = due + 1;
  restored.monitor.start();
  assert.equal(restored.calls(), 0);
  assert.equal(restored.monitor.snapshot().nextRunAt, clock.time + MIN_MONITOR_INTERVAL_MS);
  await clock.fire();
  assert.equal(restored.calls(), 1);
});

test("failed listener binding cannot arm a restored enabled monitor", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const first = await fixture(t, { dataDir });
  await first.monitor.save(config({ enabled: true }));
  await first.monitor.close();
  const blocker = createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const clock = new FakeClock();
  let calls = 0;
  await assert.rejects(startServer({ port: blocker.address().port, dataDir, monitorClock: clock,
    gateway: { listModels: async () => models, generate: async () => { calls++; return { text: svg }; } } }), /无法监听/);
  assert.equal(clock.timers.size, 0);
  assert.equal(calls, 0);
});

test("validation rejects limits and unknown models, with disabled empty config supported", async (t) => {
  const { monitor, clock } = await fixture(t);
  for (const patch of [{ enabled: "true" }, { enabled: true, models: [] }, { models: ["unknown"] },
    { models: Array(65).fill(models[0].id) }, { intervalMs: 299_999 }, { intervalMs: 300_000 },
    { intervalMs: MIN_MONITOR_INTERVAL_MS - 1 }, { intervalMs: 604_800_001 },
    { intervalMs: MIN_MONITOR_INTERVAL_MS + 0.5 }, { concurrency: 0 }, { concurrency: 9 }, { prompt: " " },
    { prompt: "x".repeat(32_001) }, { timeoutMs: 59_999 }, { timeoutMs: 3_600_001 }]) {
    await assert.rejects(monitor.save(config(patch)), { status: 400 });
  }
  await assert.rejects(monitor.toggle("true"), { status: 400 });
  assert.equal(clock.timers.size, 0);
  assert.equal(monitor.snapshot().config.enabled, false);
});

test("busy manual/retry work and active monitor rounds skip without overlap", async (t) => {
  const gate = deferred();
  let busy = true;
  let calls = 0;
  const { monitor, clock } = await fixture(t, { isBusy: () => busy,
    run: async () => { calls++; await gate.promise; return { records: [{ model: models[0], status: "completed" }] }; } });
  await monitor.save(config({ enabled: true }));
  await clock.fire();
  assert.equal(monitor.snapshot().skipped, 1);
  assert.equal(monitor.snapshot().history.length, 0);
  assert.equal(calls, 0);
  busy = false;
  const active = clock.fire();
  await flush();
  assert.equal(monitor.snapshot().running, true);
  await clock.fire();
  assert.equal(calls, 1);
  assert.equal(monitor.snapshot().skipped, 2);
  // Pause is independent of the active model request; it must not abort it.
  await monitor.toggle(false);
  assert.equal(monitor.snapshot().running, true);
  assert.equal(clock.timers.size, 0);
  gate.resolve();
  await active;
  assert.equal(monitor.snapshot().running, false);
  assert.equal(monitor.snapshot().history.length, 1);
});

test("runner exceptions, catalog race 409 and completed warnings are explicit and bounded", async (t) => {
  let mode = "throw";
  const { monitor, clock } = await fixture(t, { run: async () => {
    if (mode === "throw") throw new Error("catalog offline");
    if (mode === "race") throw Object.assign(new Error("busy"), { status: 409 });
    return { records: [{ model: models[1], status: "completed", error: "model output length limit" }] };
  } });
  await monitor.save(config({ enabled: true }));
  await clock.fire();
  assert.equal(monitor.snapshot().history[0].failed, 1);
  assert.equal(monitor.snapshot().history[0].results[0].status, "failed");
  assert.match(monitor.snapshot().lastError, /catalog offline/);
  mode = "race";
  await clock.fire();
  assert.equal(monitor.snapshot().skipped, 1);
  assert.equal(monitor.snapshot().history.length, 1);
  mode = "warning";
  for (let n = 0; n < 55; n++) await clock.fire();
  const snapshot = monitor.snapshot();
  assert.equal(snapshot.history.length, 50);
  assert.equal(snapshot.history[0].success, 0);
  assert.equal(snapshot.history[0].failed, 1);
  assert.equal(snapshot.health[0].status, "completed");
  assert.match(snapshot.health[0].error, /length limit/);
  assert.match(snapshot.lastError, /length limit/);
  assert.ok(!JSON.stringify(snapshot).includes('"output"'));
});

test("keeps only each model's latest complete pelican artwork, never raw model output", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const clock = new FakeClock();
  let mode = "complete";
  const monitor = await createMonitor({ clock, dataDir, listModels: async () => models, isBusy: () => false,
    run: async () => ({ records: [{ model: models[1], status: mode === "complete" ? "completed" : "failed",
      error: mode === "complete" ? null : "upstream unavailable", output: "RAW MODEL TEXT MUST NOT BE SAVED",
      artwork: mode === "complete" ? { kind: "svg", code: svg } : null, endedAt: clock.now() }] }) });
  t.after(() => monitor.close());
  await monitor.save(config({ enabled: true }));
  await clock.fire();
  const saved = monitor.artwork(models[1].id);
  assert.deepEqual(saved, { kind: "svg", code: svg, savedAt: clock.time });
  assert.equal(JSON.stringify(monitor.snapshot()).includes(svg), false);
  assert.equal((await readFile(join(dataDir, "monitor.json"), "utf8")).includes("RAW MODEL TEXT"), false);
  mode = "failed";
  await clock.fire();
  assert.equal(monitor.snapshot().health[0].status, "failed");
  assert.deepEqual(monitor.artwork(models[1].id), saved, "a failed run must not erase the last complete artwork");
  const disk = JSON.parse(await readFile(join(dataDir, "monitor.json"), "utf8"));
  assert.deepEqual(disk.health[0].lastArtwork, saved);
  assert.equal(JSON.stringify(disk).includes("RAW MODEL TEXT"), false);
  await monitor.close();
  const restored = await createMonitor({ clock: new FakeClock(), dataDir, listModels: async () => models,
    isBusy: () => false, run: async () => ({ records: [] }) });
  t.after(() => restored.close());
  assert.deepEqual(restored.artwork(models[1].id), saved);
  assert.deepEqual(restored.snapshot().health[0].lastArtwork, { kind: "svg", savedAt: saved.savedAt });
});

test("does not replace a complete artwork with a warning-marked truncated result", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const clock = new FakeClock();
  let warning = false;
  const monitor = await createMonitor({ clock, dataDir, listModels: async () => models, isBusy: () => false,
    run: async () => ({ records: [{ model: models[1], status: "completed",
      error: warning ? "模型达到输出上限，作品可能不完整；请查看原始输出。" : null,
      artwork: { kind: "svg", code: warning ? "<svg>partial" : svg }, endedAt: clock.now() }] }) });
  t.after(() => monitor.close());
  await monitor.save(config({ enabled: true }));
  await clock.fire();
  const saved = monitor.artwork(models[1].id);
  warning = true;
  await clock.fire();
  assert.deepEqual(monitor.artwork(models[1].id), saved);
  assert.equal(monitor.snapshot().health[0].error, "模型达到输出上限，作品可能不完整；请查看原始输出。");
});

test("serves persisted monitor artwork only through the authenticated read endpoint", async (t) => {
  const clock = new FakeClock();
  const { api, info } = await serverFixture(t, { clock });
  await api("monitor", config());
  await api("monitor/toggle", { enabled: true });
  await clock.fire();
  const snapshot = await (await api("monitor")).json();
  assert.equal(snapshot.health[0].lastArtwork.kind, "svg");
  assert.equal(JSON.stringify(snapshot).includes(svg), false);
  const artwork = await (await api(`monitor/artwork?model=${encodeURIComponent(models[1].id)}`)).json();
  assert.equal(artwork.artwork.kind, "svg");
  assert.equal(artwork.artwork.code, svg);
  assert.ok(Number.isFinite(artwork.artwork.savedAt));
  const unauthenticated = await loopbackFetch(`http://127.0.0.1:${info.port}/api/monitor/artwork?model=${encodeURIComponent(models[1].id)}`);
  assert.equal(unauthenticated.status, 403);
});

test("bounds retained artwork to 8 MiB without dropping health summaries", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const clock = new FakeClock();
  const manyModels = Array.from({ length: 9 }, (_, index) => ({ id: `mock/${index}`, name: `M${index}`, provider: "Mock" }));
  const artwork = `<svg>${"x".repeat(1_000_000 - 11)}</svg>`;
  const monitor = await createMonitor({ clock, dataDir, listModels: async () => manyModels, isBusy: () => false,
    run: async () => ({ records: manyModels.map((model) => ({ model, status: "completed", artwork: { kind: "svg", code: artwork } })) }) });
  t.after(() => monitor.close());
  await monitor.save({ ...DEFAULT_MONITOR_CONFIG, enabled: true, models: manyModels.map((model) => model.id), intervalMs: MIN_MONITOR_INTERVAL_MS });
  await clock.fire();
  const saved = JSON.parse(await readFile(join(dataDir, "monitor.json"), "utf8"));
  assert.equal(saved.health.length, 9);
  assert.equal(saved.health.filter((row) => row.lastArtwork).length, 8);
  assert.equal(monitor.artwork(manyModels[8].id), null);
  assert.equal(monitor.snapshot().health.every((row) => !Object.hasOwn(row, "code")), true);
});

test("private atomic storage restores future deadlines and overdue restarts never catch up", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const clock = new FakeClock();
  const first = await fixture(t, { clock, dataDir });
  await first.monitor.save(config({ enabled: true }));
  await clock.fire();
  const original = first.monitor.snapshot();
  assert.equal((await stat(dataDir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(dataDir, "monitor.json"))).mode & 0o777, 0o600);
  const disk = JSON.parse(await readFile(join(dataDir, "monitor.json"), "utf8"));
  assert.deepEqual(disk.config.models, [models[1].id]);
  assert.equal(disk.history.length, 1);
  assert.equal(disk.health.length, 1);
  assert.ok(!JSON.stringify(disk).includes(svg));
  await first.monitor.close();
  assert.equal(clock.timers.size, 0);
  const futureClock = new FakeClock();
  futureClock.time = clock.time + 10_000;
  const restored = await fixture(t, { clock: futureClock, dataDir });
  assert.equal(restored.monitor.snapshot().nextRunAt, original.nextRunAt);
  assert.deepEqual(restored.monitor.snapshot().history, original.history);
  assert.deepEqual(restored.monitor.snapshot().health, original.health);
  assert.equal(restored.calls(), 0);
  await restored.monitor.close();
  const overdueClock = new FakeClock();
  overdueClock.time = clock.time + 9_000_000;
  const overdue = await fixture(t, { clock: overdueClock, dataDir });
  assert.equal(overdue.calls(), 0);
  assert.equal(overdue.monitor.snapshot().nextRunAt, overdueClock.time + MIN_MONITOR_INTERVAL_MS);
  await overdueClock.fire();
  assert.equal(overdue.calls(), 1);
});

test("legacy intervals migrate to one hour without losing enabled state, records or artwork", async (t) => {
  for (const options of [
    { enabled: true, intervalMs: 300_000, remaining: 1 },
    { enabled: true, intervalMs: 1_800_000, remaining: -1 },
    { enabled: true, intervalMs: MIN_MONITOR_INTERVAL_MS - 1, remaining: 10_800_000 },
    { enabled: false, intervalMs: 300_000, remaining: null },
  ]) await t.test(JSON.stringify(options), async (t) => {
    const dataDir = await temporaryDirectory(t);
    const clock = new FakeClock();
    const checkedAt = clock.now() - 60_000;
    const saved = {
      config: config({ enabled: options.enabled, intervalMs: options.intervalMs, prompt: "保留原题目", concurrency: 2, timeoutMs: 120_000 }),
      nextRunAt: options.remaining === null ? null : clock.now() + options.remaining,
      lastError: "保留此前状态提示", skipped: 7,
      history: [{ id: "preserved-round", source: "scheduled", startedAt: checkedAt - 1000, endedAt: checkedAt,
        success: 1, failed: 0, results: [{ model: models[1], status: "completed", error: null,
          startedAt: checkedAt - 1000, endedAt: checkedAt }] }],
      health: [{ model: models[1], status: "completed", error: null, checkedAt,
        lastArtwork: { kind: "svg", code: svg, savedAt: checkedAt } }],
    };
    await writeFile(join(dataDir, "monitor.json"), JSON.stringify(saved));
    const restored = await fixture(t, { dataDir, clock,
      listModels: async () => { throw new Error("restoration must not call the model catalog"); } });
    const snapshot = restored.monitor.snapshot();
    const expectedConfig = { ...saved.config, intervalMs: MIN_MONITOR_INTERVAL_MS };
    const due = options.enabled ? clock.now() + MIN_MONITOR_INTERVAL_MS : null;
    assert.deepEqual(snapshot.config, expectedConfig);
    assert.equal(snapshot.nextRunAt, due);
    assert.deepEqual(snapshot.history, saved.history);
    assert.deepEqual(snapshot.health, [{ ...saved.health[0], lastArtwork: { kind: "svg", savedAt: checkedAt } }]);
    assert.deepEqual(restored.monitor.artwork(models[1].id), saved.health[0].lastArtwork);
    assert.equal(snapshot.lastError, saved.lastError);
    assert.equal(snapshot.skipped, saved.skipped);
    assert.equal(restored.calls(), 0, "migration itself must not run models");
    assert.equal(clock.timers.size, options.enabled ? 1 : 0);
    if (options.enabled) assert.equal([...clock.timers.values()][0].due, due);
    const disk = JSON.parse(await readFile(join(dataDir, "monitor.json"), "utf8"));
    assert.deepEqual(disk, { ...saved, config: expectedConfig, nextRunAt: due });
    assert.equal((await stat(join(dataDir, "monitor.json"))).mode & 0o777, 0o600);
    await restored.monitor.close();
    clock.time += 60_000;
    const restarted = await fixture(t, { dataDir, clock });
    assert.deepEqual(restarted.monitor.snapshot().config, expectedConfig);
    assert.equal(restarted.monitor.snapshot().nextRunAt, due, "persisted migration must not slide on the next restart");
    assert.equal(restarted.calls(), 0);
    if (options.enabled) {
      await clock.fire();
      assert.equal(restarted.calls(), 1);
      assert.deepEqual(restarted.monitor.snapshot().history[0].results.map((row) => row.model.id), saved.config.models);
    }
  });
});

test("a migrated deferred monitor cannot execute before host startup or catch up after a delayed bind", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const clock = new FakeClock();
  await writeFile(join(dataDir, "monitor.json"), JSON.stringify({
    config: config({ enabled: true, intervalMs: 300_000 }), nextRunAt: clock.now() - 1,
  }));
  const restored = await fixture(t, { dataDir, clock, deferStart: true });
  assert.equal(restored.monitor.snapshot().config.enabled, true);
  assert.equal(restored.monitor.snapshot().nextRunAt, clock.now() + MIN_MONITOR_INTERVAL_MS);
  assert.equal(clock.timers.size, 0);
  assert.equal(restored.calls(), 0);
  clock.time += MIN_MONITOR_INTERVAL_MS + 1;
  restored.monitor.start();
  assert.equal(restored.calls(), 0);
  assert.equal(restored.monitor.snapshot().nextRunAt, clock.now() + MIN_MONITOR_INTERVAL_MS);
  await clock.fire();
  assert.equal(restored.calls(), 1);
});

test("failed migration writes preserve restored records and disk state but safely pause scheduling", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const clock = new FakeClock();
  const saved = { config: config({ enabled: true, intervalMs: 300_000 }), nextRunAt: clock.now() + 1,
    history: [{ id: "preserved", startedAt: clock.now() - 2000, endedAt: clock.now() - 1000, success: 1, failed: 0,
      source: "scheduled", results: [{ model: models[1], status: "completed", error: null,
        startedAt: clock.now() - 2000, endedAt: clock.now() - 1000 }] }],
    health: [{ model: models[1], status: "completed", error: null, checkedAt: clock.now() - 1000,
      lastArtwork: { kind: "svg", code: svg, savedAt: clock.now() - 1000 } }] };
  const original = JSON.stringify(saved);
  await writeFile(join(dataDir, "monitor.json"), original);
  const realOpen = filesystem.open;
  // Inject a filesystem fault only for this test's private temporary directory.
  // No permission changes, model calls or production persistence are involved.
  const mocked = t.mock.method(filesystem, "open", async (path, ...args) => {
    if (dirname(String(path)) === dataDir) throw Object.assign(new Error("simulated migration write denied"), { code: "EACCES" });
    return realOpen(path, ...args);
  });
  syncBuiltinESMExports();
  let restored;
  try { restored = await fixture(t, { dataDir, clock }); }
  finally { mocked.mock.restore(); syncBuiltinESMExports(); }
  const snapshot = restored.monitor.snapshot();
  assert.equal(snapshot.config.intervalMs, MIN_MONITOR_INTERVAL_MS);
  assert.equal(snapshot.config.enabled, false);
  assert.equal(snapshot.nextRunAt, null);
  assert.deepEqual(snapshot.config.models, saved.config.models);
  assert.deepEqual(snapshot.history, saved.history);
  assert.equal(snapshot.health[0].status, saved.health[0].status);
  assert.deepEqual(restored.monitor.artwork(models[1].id), saved.health[0].lastArtwork);
  assert.match(snapshot.lastError, /迁移保存失败.*安全暂停/);
  assert.equal(clock.timers.size, 0);
  assert.equal(restored.calls(), 0);
  assert.equal(await readFile(join(dataDir, "monitor.json"), "utf8"), original);
});

test("previously invalid stored intervals are not silently migrated or overwritten", async (t) => {
  for (const intervalMs of [299_999, 300_000.5]) {
    const dataDir = await temporaryDirectory(t);
    const original = JSON.stringify({ config: config({ enabled: true, intervalMs }) });
    await writeFile(join(dataDir, "monitor.json"), original);
    const restored = await fixture(t, { dataDir });
    assert.equal(restored.monitor.snapshot().config.enabled, false);
    assert.match(restored.monitor.snapshot().lastError, /恢复.*安全暂停/);
    assert.equal(restored.clock.timers.size, 0);
    assert.equal(restored.calls(), 0);
    assert.equal(await readFile(join(dataDir, "monitor.json"), "utf8"), original);
  }
});

test("existing three-hour configs keep their interval and future deadline unchanged", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const clock = new FakeClock();
  const intervalMs = 10_800_000;
  const saved = { config: config({ enabled: true, intervalMs }), nextRunAt: clock.now() + intervalMs - 10_000 };
  const original = JSON.stringify(saved);
  await writeFile(join(dataDir, "monitor.json"), original);
  const restored = await fixture(t, { dataDir, clock });
  assert.deepEqual(restored.monitor.snapshot().config, saved.config);
  assert.equal(restored.monitor.snapshot().nextRunAt, saved.nextRunAt);
  assert.equal([...clock.timers.values()][0].due, saved.nextRunAt);
  assert.equal(restored.calls(), 0);
  assert.equal(await readFile(join(dataDir, "monitor.json"), "utf8"), original, "non-migrated state is not rewritten on restoration");
  await restored.monitor.close();
  clock.time = saved.nextRunAt + 1;
  const overdue = await fixture(t, { dataDir, clock });
  assert.equal(overdue.monitor.snapshot().config.intervalMs, intervalMs);
  assert.equal(overdue.monitor.snapshot().nextRunAt, clock.now() + intervalMs);
  assert.equal(overdue.calls(), 0);
});

test("monitor API enforces the one-hour lower bound without scheduling rejected requests", async (t) => {
  const { api, clock } = await serverFixture(t);
  for (const intervalMs of [300_000, MIN_MONITOR_INTERVAL_MS - 1]) {
    const response = await api("monitor", config({ enabled: true, intervalMs }));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /1 小时至 7 天/);
    assert.equal(clock.timers.size, 0);
  }
  for (const intervalMs of [MIN_MONITOR_INTERVAL_MS, 604_800_000]) {
    assert.equal((await api("monitor", config({ enabled: true, intervalMs }))).status, 200);
    const snapshot = await (await api("monitor")).json();
    assert.equal(snapshot.config.intervalMs, intervalMs);
    assert.equal(snapshot.nextRunAt, clock.now() + intervalMs);
  }
});

test("close is idempotent, and saves queued before closing cannot restart timers", async (t) => {
  const catalogEntered = deferred();
  const catalogGate = deferred();
  const { monitor, clock, calls } = await fixture(t, { listModels: async () => {
    catalogEntered.resolve();
    await catalogGate.promise;
    return models;
  } });
  const saving = monitor.save(config());
  await catalogEntered.promise;
  const queued = assert.rejects(monitor.save(config({ enabled: true })), { status: 503 });
  const firstClose = monitor.close();
  const secondClose = monitor.close();
  catalogGate.resolve();
  await Promise.all([saving, queued, firstClose, secondClose]);
  monitor.start();
  await assert.rejects(monitor.save(config({ enabled: true })), { status: 503 });
  await assert.rejects(monitor.toggle(true), { status: 503 });
  assert.equal(monitor.snapshot().config.enabled, false);
  assert.equal(clock.timers.size, 0);
  assert.equal(calls(), 0);
});

test("corrupt storage is safely disabled and write failures cannot report successful enabling", async (t) => {
  const dataDir = await temporaryDirectory(t);
  await writeFile(join(dataDir, "monitor.json"), "not json");
  const corrupt = await fixture(t, { dataDir });
  assert.equal(corrupt.monitor.snapshot().config.enabled, false);
  assert.match(corrupt.monitor.snapshot().lastError, /恢复.*安全暂停/);
  assert.equal(corrupt.clock.timers.size, 0);
  const notDirectory = join(dataDir, "not-a-directory");
  await writeFile(notDirectory, "x");
  const failing = await fixture(t, { dataDir: notDirectory });
  await assert.rejects(failing.monitor.save(config({ enabled: true })), { status: 500 });
  assert.equal(failing.monitor.snapshot().config.enabled, false);
  assert.equal(failing.monitor.snapshot().nextRunAt, null);
  assert.equal(failing.clock.timers.size, 0);
  assert.match(failing.monitor.snapshot().lastError, /保存失败/);
});

test("pause does not require a working model catalog", async (t) => {
  let offline = false;
  const { monitor, clock } = await fixture(t, { listModels: async () => {
    if (offline) throw new Error("offline");
    return models;
  } });
  await monitor.save(config({ enabled: true }));
  offline = true;
  await monitor.toggle(false);
  assert.equal(clock.timers.size, 0);
  assert.equal(monitor.snapshot().config.enabled, false);
});

test("monitor API triggers selected scheduled rows and skips an active manual round", async (t) => {
  const calls = [];
  const gate = deferred();
  const { api, clock } = await serverFixture(t, { generate: async ({ model, prompt }) => {
    calls.push({ id: model.id, prompt });
    if (prompt === "manual") await gate.promise;
    return { text: svg };
  } });
  assert.equal((await (await api("monitor")).json()).config.enabled, false);
  assert.equal((await api("monitor", config())).status, 200);
  assert.equal((await api("monitor/toggle", { enabled: true })).status, 200);
  assert.equal(calls.length, 0);
  await clock.fire();
  assert.deepEqual(calls.map((call) => call.id), [models[1].id]);
  let current = await (await api("state")).json();
  assert.equal(current.source, "scheduled");
  assert.equal(current.records[0].attempt, 1);
  assert.equal(current.running, false);
  const manual = { models: [models[0].id], prompt: "manual", concurrency: 1, timeoutMs: 60_000 };
  assert.equal((await api("run", manual)).status, 202);
  const id = (await (await api("state")).json()).id;
  await clock.fire();
  let monitor = await (await api("monitor")).json();
  assert.equal(monitor.skipped, 1);
  assert.equal(monitor.history.length, 1);
  current = await (await api("state")).json();
  assert.equal(current.id, id);
  assert.equal(current.source, "manual");
  assert.equal(calls.length, 2);
  assert.equal((await api("monitor/toggle", { enabled: false })).status, 200);
  gate.resolve();
  for (let n = 0; n < 20; n++) if (!(await (await api("state")).json()).running) break;
  monitor = await (await api("monitor")).json();
  assert.equal(monitor.config.enabled, false);
});

test("server close clears future timers and aborts/drains the current scheduled request", async (t) => {
  const called = deferred();
  let aborted = false;
  const { api, clock, info } = await serverFixture(t, { generate: ({ signal }) => new Promise((resolve, reject) => {
    called.resolve();
    signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
  }) });
  await api("monitor", config({ enabled: true }));
  const running = clock.fire();
  await called.promise;
  await info.close();
  await running;
  assert.equal(aborted, true);
  assert.equal(clock.timers.size, 0);
});

test("monitor API write errors return 500 without an enabled config", async (t) => {
  const dataDir = await temporaryDirectory(t);
  const { api, clock } = await serverFixture(t, { dataDir });
  // The private owner record must be writable at startup. Fail only the
  // monitor's later atomic rename, not the service-ownership initialization.
  await filesystem.mkdir(join(dataDir, "monitor.json"));
  assert.equal((await api("monitor", config({ enabled: true }))).status, 500);
  const snapshot = await (await api("monitor")).json();
  assert.equal(snapshot.config.enabled, false);
  assert.match(snapshot.lastError, /保存失败/);
  assert.equal(clock.timers.size, 0);
});
