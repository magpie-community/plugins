import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { encodeSnapshot, updateSnapshot } from "../snapshot.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "smart-title-store-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "sessions.generated.js");
  const rows = async () => JSON.parse((await readFile(file, "utf8")).slice("globalThis.smartTitleSessions = ".length, -2));
  return { dir, file, rows };
}

test("concurrent follow-ups see prior topics and duplicate events run once", async (t) => {
  const { dir, rows } = await fixture(t);
  let calls = 0;
  const pending = Array.from({ length: 1000 }, () => updateSnapshot(dir, "a", 3, (prior) => {
    calls++;
    return { topic: prior.topic, title: "final" };
  }));
  pending.push(updateSnapshot(dir, "a", 1, () => ({ topic: "project", title: "initial" })));
  pending.push(updateSnapshot(dir, "b", 2, () => ({ title: "other" })));
  await Promise.all(pending);
  assert.equal(calls, 1);
  assert.deepEqual(await rows(), [
    { key: "a", event: 3, topic: "project", title: "final" },
    { key: "b", event: 2, title: "other" },
  ]);
  await updateSnapshot(dir, "a", 1, () => assert.fail("older event replayed"));
});

test("sorting, eviction and retention use request order, not reply order", async (t) => {
  const { dir, rows } = await fixture(t);
  await Promise.all(Array.from({ length: 250 }, (_, i) =>
    updateSnapshot(dir, String(i), 250 - i, () => ({ title: String(i) }))));
  await updateSnapshot(dir, "very-late", 0, () => ({ title: "late" }));
  assert.deepEqual((await rows()).map(row => row.event), Array.from({ length: 200 }, (_, i) => 250 - i));
  assert.deepEqual(await readdir(dir), ["sessions.generated.js"]);
});

test("one failed or aborted callback does not break other agents", async (t) => {
  const { dir, rows } = await fixture(t);
  const active = new AbortController();
  const results = await Promise.allSettled([
    updateSnapshot(dir, "a", 1, () => ({ title: "cancelled" }), active.signal),
    updateSnapshot(dir, "b", 2, () => { throw new Error("bad title"); }),
    updateSnapshot(dir, "c", 3, () => {
      active.abort();
      return { title: "kept" };
    }),
    updateSnapshot(dir, "d", 4, () => null),
  ]);
  assert.equal(results[0].reason.name, "AbortError");
  assert.match(results[1].reason.message, /bad title/);
  assert.equal(results[2].status, "fulfilled");
  assert.equal(results[3].status, "fulfilled");
  assert.deepEqual(await rows(), [{ key: "c", event: 3, title: "kept" }]);
});

test("adapter state stays private and a malformed row cannot poison its batch", async (t) => {
  const { dir, rows } = await fixture(t);
  await Promise.all([
    updateSnapshot(dir, "a", 10, () => ({
      title: "safe", label: "review", kind: "subagent", agent: "codex",
      query: "private prompt", output: "private response", session: "raw id",
    })),
    assert.rejects(updateSnapshot(dir, "b", 11, () => ({ title: 2n })), /invalid title column/),
  ]);
  assert.deepEqual(await rows(), [
    { key: "a", event: 10, title: "safe", label: "review", kind: "subagent", agent: "codex" },
  ]);
});

test("aborted waiters leave another runtime's lease untouched", async (t) => {
  const { dir, file } = await fixture(t);
  await writeFile(file + ".lock", "foreign");
  const controller = new AbortController();
  const pending = updateSnapshot(dir, "a", 2, () => assert.fail("unexpected callback"), controller.signal);
  setTimeout(() => controller.abort(), 25);
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(await readFile(file + ".lock", "utf8"), "foreign");
  assert.deepEqual(await readdir(dir), ["sessions.generated.js.lock"]);
});

test("clearing or externally replacing a snapshot invalidates duplicate hints", async (t) => {
  const { dir, file, rows } = await fixture(t);
  const write = () => updateSnapshot(dir, "a", 2, () => ({ title: "new" }));
  await write();
  // A confirmed duplicate can settle while a different host owns the lease.
  await writeFile(file + ".lock", "foreign");
  await updateSnapshot(dir, "a", 2, () => assert.fail("replayed"));
  await unlink(file + ".lock");
  await unlink(file);
  await write();
  assert.equal((await rows())[0].title, "new");
  await writeFile(file, encodeSnapshot([{ key: "b", event: 1, title: "external" }]));
  await write();
  assert.deepEqual((await rows()).map(row => row.key), ["a", "b"]);
  await writeFile(file, "not a snapshot");
  await assert.rejects(write(), /invalid title snapshot/);
  assert.equal(await readFile(file, "utf8"), "not a snapshot");
  await unlink(file);
  await write();
  assert.deepEqual(await readdir(dir), ["sessions.generated.js"]);
});

test("independent worker runtimes share one snapshot without losing updates", async (t) => {
  const { dir, rows } = await fixture(t);
  const url = new URL("../snapshot.mjs", import.meta.url).href;
  await Promise.all(Array.from({ length: 4 }, (_, i) => new Promise((resolve, reject) => {
    const code = `import { updateSnapshot } from ${JSON.stringify(url)};
      await Promise.all(Array.from({ length: 30 }, (_, j) =>
        updateSnapshot(${JSON.stringify(dir)}, "${i}-" + j, ${i} * 30 + j, () => ({ title: String(j) }))));`;
    const worker = new Worker(new URL("data:text/javascript," + encodeURIComponent(code)));
    worker.once("error", reject);
    worker.once("exit", code => code ? reject(new Error("exit " + code)) : resolve());
  })));
  const result = await rows();
  assert.equal(new Set(result.map(row => row.key)).size, 120);
  assert.equal(result[0].event, 119);
});
