import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { diffSnapshots, snapshotFromData, trackModelChanges, emptyChanges } from "../src/changes.js";

function data(channels) {
  return { channels };
}

function channel(id, label, models, extra = {}) {
  return { id, label, models: models.map((model) => ({ model, displayName: model.toUpperCase() })), ...extra };
}

test("snapshot normalizes channel ids, keeps model case, and keeps channel names", () => {
  const snapshot = snapshotFromData(data([
    channel("Demo", "演示渠道", ["B", "a", "A"]),
  ]), "2026-01-01T00:00:00.000Z");
  assert.deepEqual(snapshot.channels.map((item) => item.id), ["Demo"]);
  assert.deepEqual(snapshot.channels[0].models.map((item) => item.id), ["a", "A", "B"]);
  assert.equal(snapshot.channels[0].label, "演示渠道");
});

test("snapshot keeps case-distinct models and reports only the newly added id", () => {
  const previous = snapshotFromData(data([channel("demo", "Demo", ["Model"])]));
  const current = snapshotFromData(data([channel("demo", "Demo", ["Model", "model"])]));
  assert.deepEqual(current.channels[0].models.map((item) => item.id), ["model", "Model"]);
  const changes = diffSnapshots(previous, current);
  assert.equal(changes.addedCount, 1);
  assert.equal(changes.removedCount, 0);
  assert.deepEqual(changes.added[0].models.map((model) => model.id), ["model"]);
});

test("first snapshot creates a baseline without reporting every model as new", () => {
  const changes = diffSnapshots(null, snapshotFromData(data([channel("demo", "Demo", ["m1"])])));
  assert.equal(changes.baselineReady, false);
  assert.deepEqual(changes.added, []);
  assert.deepEqual(changes.removed, []);
});

test("diff reports added and removed models grouped by channel", () => {
  const previous = snapshotFromData(data([
    channel("demo", "Demo", ["m1", "m2"]),
    channel("other", "Other", ["x"]),
  ]));
  const current = snapshotFromData(data([
    channel("demo", "Demo", ["m2", "m3"]),
    channel("other", "Other", ["x", "y"]),
  ]));
  const changes = diffSnapshots(previous, current, "2026-01-02T00:00:00.000Z");
  assert.equal(changes.addedCount, 2);
  assert.equal(changes.removedCount, 1);
  assert.deepEqual(changes.added.map((row) => [row.channelId, row.models.map((model) => model.id)]), [["demo", ["m3"]], ["other", ["y"]]]);
  assert.deepEqual(changes.removed.map((row) => [row.channelId, row.models.map((model) => model.id)]), [["demo", ["m1"]]]);
});

test("incomplete channel catalogs are skipped to avoid false removals", () => {
  const previous = snapshotFromData(data([channel("demo", "Demo", ["m1", "m2"], { catalogMissing: true })]));
  const current = snapshotFromData(data([channel("demo", "Demo", ["m1"], { catalogMissing: true })]));
  const changes = diffSnapshots(previous, current);
  assert.equal(changes.addedCount, 0);
  assert.equal(changes.removedCount, 0);
});

test("an empty snapshot path falls back to the platform state directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-default-snapshot-"));
  const previousLocal = process.env.LOCALAPPDATA;
  const previousXdg = process.env.XDG_STATE_HOME;
  process.env.LOCALAPPDATA = dir;
  process.env.XDG_STATE_HOME = dir;
  try {
    const changes = trackModelChanges({ file: "", data: data([channel("demo", "Demo", ["m1"])]), enabled: true, now: "2026-01-01T00:00:00.000Z" });
    assert.equal(changes.baselineReady, false);
    assert.equal(fs.existsSync(path.join(dir, "magpie-model-pricing", "model-snapshot.json")), true);
  } finally {
    if (previousLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocal;
    if (previousXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousXdg;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("snapshot merges complete duplicate channels without importing incomplete rows", () => {
  const snapshot = snapshotFromData(data([
    channel("DEMO", "Same", ["B", "a"]),
    channel("demo", "Same", ["A", "c"], { catalogMissing: true }),
    channel("alpha", "Same", ["z"]),
  ]), "2026-01-01T00:00:00.000Z");
  assert.deepEqual(snapshot.channels.map((item) => item.id), ["alpha", "DEMO"]);
  assert.equal(snapshot.channels[1].complete, true, "a complete duplicate upgrades an incomplete row");
  assert.deepEqual(snapshot.channels[1].models.map((item) => item.id), ["a", "B"], "incomplete duplicate models are not trusted");
});

test("incomplete-to-complete transitions do not invent additions or removals", () => {
  const previous = snapshotFromData(data([channel("demo", "Demo", ["m1", "m2"], { catalogMissing: true })]));
  const current = snapshotFromData(data([channel("DEMO", "Demo", ["m1"])]));
  const changes = diffSnapshots(previous, current);
  assert.equal(changes.addedCount, 0);
  assert.equal(changes.removedCount, 0);

  const reverse = diffSnapshots(current, previous);
  assert.equal(reverse.addedCount, 0);
  assert.equal(reverse.removedCount, 0);
});

test("tracking persists only when the model catalog changes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-changes-"));
  const file = path.join(dir, "snapshot.json");
  try {
    const first = trackModelChanges({ file, data: data([channel("demo", "Demo", ["m1"])]), enabled: true, now: "2026-01-01T00:00:00.000Z" });
    assert.equal(first.baselineReady, false);
    const before = fs.statSync(file).mtimeMs;
    const second = trackModelChanges({ file, data: data([channel("demo", "Demo", ["m1"])]), enabled: true, now: "2026-01-02T00:00:00.000Z" });
    assert.equal(second.baselineReady, true);
    assert.equal(second.addedCount, 0);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).updatedAt, "2026-01-01T00:00:00.000Z");
    assert.equal(fs.statSync(file).mtimeMs, before);
    const third = trackModelChanges({ file, data: data([channel("demo", "Demo", ["m1", "m2"])]), enabled: true, now: "2026-01-03T00:00:00.000Z" });
    assert.equal(third.addedCount, 1);
    assert.equal(third.added[0].models[0].id, "m2");
    const disabled = trackModelChanges({ file, data: data([channel("demo", "Demo", [])]), enabled: false, now: "2026-01-04T00:00:00.000Z" });
    assert.deepEqual(disabled, emptyChanges("2026-01-04T00:00:00.000Z"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a semantically unchanged snapshot with different channel case or model order is not rewritten", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-changes-normalize-"));
  const file = path.join(dir, "snapshot.json");
  try {
    const raw = {
      version: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      channels: [
        { id: "DEMO", label: "Demo", complete: true, models: [{ id: "B", name: "B" }, { id: "a", name: "A" }] },
      ],
    };
    fs.writeFileSync(file, JSON.stringify(raw, null, 2));
    const before = fs.readFileSync(file, "utf8");
    const mtime = fs.statSync(file).mtimeMs;
    const changes = trackModelChanges({
      file,
      data: data([channel("demo", "Demo", ["a", "B"])]),
      now: "2026-01-02T00:00:00.000Z",
    });
    assert.equal(changes.baselineReady, true);
    assert.equal(changes.addedCount, 0);
    assert.equal(changes.removedCount, 0);
    assert.equal(fs.readFileSync(file, "utf8"), before);
    assert.equal(fs.statSync(file).mtimeMs, mtime);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a corrupt snapshot is replaced by a fresh baseline without false changes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-changes-corrupt-"));
  const file = path.join(dir, "snapshot.json");
  try {
    fs.writeFileSync(file, "{broken");
    const changes = trackModelChanges({
      file,
      data: data([channel("demo", "Demo", ["m1"])]),
      now: "2026-01-01T00:00:00.000Z",
    });
    assert.equal(changes.baselineReady, false);
    assert.equal(changes.addedCount, 0);
    assert.equal(changes.removedCount, 0);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.version, 1);
    assert.equal(saved.channels[0].id, "demo");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a malformed snapshot model list invalidates the baseline instead of implying removals", () => {
  const previous = { version: 1, updatedAt: "2026-01-01T00:00:00.000Z", channels: [{ id: "demo", label: "Demo", complete: true, models: {} }] };
  const current = snapshotFromData(data([channel("demo", "Demo", ["m1"])]));
  const changes = diffSnapshots(previous, current);
  assert.equal(changes.baselineReady, false);
  assert.equal(changes.addedCount, 0);
  assert.equal(changes.removedCount, 0);
});

test("a failed atomic snapshot write reports a Chinese error and removes its temp file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-changes-write-"));
  const file = path.join(dir, "snapshot.json");
  const originalRename = fs.renameSync;
  try {
    fs.writeFileSync(file, JSON.stringify(snapshotFromData(data([channel("demo", "Demo", ["m1"])]), "2026-01-01T00:00:00.000Z")));
    const before = fs.readFileSync(file, "utf8");
    fs.renameSync = () => { throw new Error("simulated rename failure"); };
    assert.throws(
      () => trackModelChanges({ file, data: data([channel("demo", "Demo", ["m1", "m2"])]), now: "2026-01-02T00:00:00.000Z" }),
      /模型快照写入失败：.*simulated rename failure/,
    );
    assert.equal(fs.readFileSync(file, "utf8"), before, "the last good snapshot stays intact");
    assert.deepEqual(fs.readdirSync(dir), ["snapshot.json"], "the partial temp file is cleaned up");
  } finally {
    fs.renameSync = originalRename;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tracking reuses an unchanged snapshot and invalidates it after external edits", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-changes-cache-"));
  const file = path.join(dir, "snapshot.json");
  const originalParse = JSON.parse;
  let parses = 0;
  JSON.parse = (...args) => {
    parses += 1;
    return originalParse(...args);
  };
  const current = data([channel("demo", "Demo", ["m1"])]);
  try {
    fs.writeFileSync(file, JSON.stringify(snapshotFromData(current, "2026-01-01T00:00:00.000Z")));

    parses = 0;
    const unchanged = trackModelChanges({ file, data: current, now: "2026-01-02T00:00:00.000Z" });
    assert.equal(parses, 1, "the first unchanged read parses the persisted snapshot once");
    assert.equal(unchanged.baselineReady, true);
    assert.equal(unchanged.addedCount, 0);
    assert.equal(unchanged.removedCount, 0);

    parses = 0;
    trackModelChanges({ file, data: current, now: "2026-01-03T00:00:00.000Z" });
    assert.equal(parses, 0, "the second unchanged read reuses the normalized snapshot");

    const external = snapshotFromData(data([channel("demo", "Demo", ["m1", "m2"])]), "2026-01-04T00:00:00.000Z");
    fs.writeFileSync(file, JSON.stringify(external));
    parses = 0;
    const edited = trackModelChanges({ file, data: current, now: "2026-01-05T00:00:00.000Z" });
    assert.equal(parses, 1, "changed bytes invalidate the snapshot cache");
    assert.equal(edited.baselineReady, true);
    assert.equal(edited.removedCount, 1);
    assert.deepEqual(edited.removed[0].models.map((model) => model.id), ["m2"]);

    fs.writeFileSync(file, "{broken");
    parses = 0;
    const repaired = trackModelChanges({ file, data: current, now: "2026-01-06T00:00:00.000Z" });
    assert.equal(parses, 1);
    assert.equal(repaired.baselineReady, false, "malformed bytes start a fresh baseline");
    assert.equal(repaired.removedCount, 0);
  } finally {
    JSON.parse = originalParse;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an unchanged tracking pass normalizes and sorts only the current catalog", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-changes-sort-"));
  const file = path.join(dir, "snapshot.json");
  const compareDescriptor = Object.getOwnPropertyDescriptor(Intl.Collator.prototype, "compare");
  let comparisons = 0;
  Object.defineProperty(Intl.Collator.prototype, "compare", {
    configurable: true,
    writable: true,
    value: function (...args) {
      comparisons += 1;
      return compareDescriptor.get.call(this, ...args);
    },
  });
  const current = data(Array.from({ length: 24 }, (_, channelIndex) => channel(
    `channel-${channelIndex}`,
    `Channel ${channelIndex}`,
    Array.from({ length: 12 }, (_, modelIndex) => `model-${(modelIndex * 7 + channelIndex) % 12}`).reverse(),
  )));
  try {
    comparisons = 0;
    snapshotFromData(current, "2026-01-01T00:00:00.000Z");
    const oneNormalization = comparisons;
    assert.ok(oneNormalization > 100, "fixture exercises real sorting work");

    trackModelChanges({ file, data: current, now: "2026-01-01T00:00:00.000Z" });
    comparisons = 0;
    const changes = trackModelChanges({ file, data: current, now: "2026-01-02T00:00:00.000Z" });
    assert.equal(changes.addedCount, 0);
    assert.equal(changes.removedCount, 0);
    assert.equal(comparisons, oneNormalization, "unchanged tracking must not re-normalize or re-sort the baseline");
  } finally {
    Object.defineProperty(Intl.Collator.prototype, "compare", compareDescriptor);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
