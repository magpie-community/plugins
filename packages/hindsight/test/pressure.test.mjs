import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlugin } from "../lib/plugin.mjs";
import { createConversationStore } from "../lib/turns.mjs";
import { createActivity } from "../lib/activity.mjs";

const context = extra => ({ origin: "local", session: "synthetic", protocol: "chat", agent: "claude",
  success: true, options: { agents: ["claude"] }, state: {}, ...extra });
const user = content => ({ role: "user", content });
const request = (plugin, text, ctx = context()) => plugin.onRequest({ messages: [user(text)] }, ctx);
const hit = () => Response.json({ results: [{ text: "fixture memory" }] });

test("a burst shares one recall across cancellations and frees all 16 independent slots", async () => {
  const pending = [];
  const codes = [];
  const plugin = createPlugin({
    fetcher: () => new Promise(resolve => pending.push(resolve)),
    observe: event => codes.push(event.code)
  });
  const controllers = Array.from({ length: 64 }, () => new AbortController());
  const shared = controllers.map(({ signal }) => request(plugin, "same", context({ signal })));
  for (const controller of controllers.slice(0, 48)) controller.abort();
  assert.equal(pending.length, 1);
  const others = Array.from({ length: 15 }, (_, i) => request(plugin, "distinct " + i));
  assert.equal(pending.length, 16);
  const late = request(plugin, "same");
  assert.equal(await request(plugin, "overflow"), undefined);
  assert.equal(codes.filter(code => code === "busy").length, 1);
  for (const resolve of pending) resolve(hit());
  const results = await Promise.all(shared);
  assert.ok(results.slice(0, 48).every(result => result === undefined));
  assert.equal(new Set(results.slice(48).map(result => result.messages[0].content)).size, 1);
  assert.deepEqual(await late, results.at(-1));
  await Promise.all(others);
  const retry = request(plugin, "overflow");
  assert.equal(pending.length, 17);
  pending.at(-1)(hit());
  assert.match((await retry).messages[0].content, /fixture memory/);
});

test("a slow pre-throttle success cannot cancel a newer 429 or admit a second recovery probe", async () => {
  const originalNow = Date.now;
  const pending = new Map();
  const calls = [];
  let now = originalNow();
  const plugin = createPlugin({ fetcher: async (_url, init) => {
    const query = JSON.parse(init.body).query;
    calls.push(query);
    if (query === "limited") return Response.json({}, { status: 429 });
    if (query.startsWith("slow") || query === "probe") return new Promise(resolve => pending.set(query, resolve));
    return hit();
  } });
  try {
    Date.now = () => now;
    const slow1 = request(plugin, "slow1");
    const slow2 = request(plugin, "slow2");
    await request(plugin, "limited");
    pending.get("slow1")(hit());
    await slow1;
    assert.equal(await request(plugin, "too early"), undefined);
    now += 15000;
    const probe = request(plugin, "probe");
    pending.get("slow2")(hit());
    await slow2;
    assert.equal(await request(plugin, "second probe"), undefined);
    pending.get("probe")(hit());
    await probe;
    assert.ok(await request(plugin, "resumed"));
    assert.deepEqual(calls, ["slow1", "slow2", "limited", "probe", "resumed"]);
  } finally {
    Date.now = originalNow;
  }
});

test("late success and failure of replaced queries cannot overwrite or delete the current turn", async () => {
  const pending = new Map();
  const plugin = createPlugin({ fetcher: (_url, init) => {
    const { query } = JSON.parse(init.body);
    if (pending.has(query)) return Response.json({ results: [{ text: "unexpected duplicate" }] });
    return new Promise(resolve => pending.set(query, resolve));
  } });
  const ask = query => request(plugin, "same wire", context({ query }));
  const oldest = ask("old"), stale = ask("stale"), current = ask("new");
  pending.get("new")(hit());
  const expected = await current;
  assert.match(expected.messages[0].content, /fixture memory/);
  pending.get("stale")(Response.json({}, { status: 503 }));
  assert.equal(await stale, undefined);
  assert.deepEqual(await ask("new"), expected);
  pending.get("old")(Response.json({ results: [{ text: "old answer" }] }));
  assert.match((await oldest).messages[0].content, /old answer/);
  assert.deepEqual(await ask("new"), expected);
});

test("a throttled bank runs one probe after cooldown and resumes normal traffic", async () => {
  const originalNow = Date.now;
  let now = originalNow(), calls = 0, resolveProbe;
  const plugin = createPlugin({ fetcher: async () => {
    calls++;
    if (calls === 1) return Response.json({}, { status: 429 });
    if (calls === 2) return new Promise(resolve => { resolveProbe = resolve; });
    return hit();
  } });
  try {
    Date.now = () => now;
    await request(plugin, "throttled");
    now += 14999;
    await request(plugin, "still cooling");
    assert.equal(calls, 1);
    now++;
    const probe = request(plugin, "probe");
    const duplicates = Array.from({ length: 8 }, () => request(plugin, "probe"));
    const others = await Promise.all(Array.from({ length: 16 }, (_, i) => request(plugin, "other " + i)));
    assert.ok(others.every(result => result === undefined));
    assert.equal(calls, 2);
    resolveProbe(hit());
    for (const result of await Promise.all([probe, ...duplicates])) assert.match(result.messages[0].content, /fixture memory/);
    assert.ok(await request(plugin, "resumed"));
    assert.equal(calls, 3);
  } finally {
    Date.now = originalNow;
  }
});

test("entry LRU refresh does not extend TTL or let stale entries block a replacement", () => {
  let now = 0;
  const store = createConversationStore({ clock: () => now });
  const cache = store(context(), {});
  cache.set("keep", { text: "hot" }, 5);
  for (let i = 0; i < 199; i++) cache.set(i, { text: "cold" });
  now = 4;
  assert.equal(cache.get("keep").text, "hot");
  cache.set("new", { text: "latest" });
  assert.equal(cache.get(0), undefined);
  assert.equal(cache.get("keep").text, "hot");
  now = 5;
  assert.equal(cache.get("keep"), undefined);
  cache.set("keep", { text: "new copy" });
  assert.equal(cache.get(1).text, "cold");
  assert.equal(cache.get("keep").text, "new copy");
});

test("a single entry above the byte budget cannot evict another session or remain resident", () => {
  const store = createConversationStore({ maxBytes: 1024 });
  const first = store({ session: "first" }, {});
  const second = store({ session: "second" }, {});
  first.set("warm", { text: "stable" });
  const responseId = "response:" + "x".repeat(2000);
  second.set(responseId, { query: "ok" });
  assert.equal(second.get(responseId), undefined);
  for (const value of [{ text: "🔥".repeat(400) }, { tools: [{ id: "x".repeat(10000) }] },
    { tools: [{ type: "function_call", call_id: "问".repeat(500) }] }]) {
    second.set("large", value);
    assert.ok(!second.get("large"));
    assert.equal(first.get("warm")?.text, "stable");
  }
  second.set("small", { query: "ok" });
  assert.equal(second.get("small")?.query, "ok");
});

test("a long tool loop keeps the active turn while retiring old links at the session limit", async () => {
  let reads = 0;
  const plugin = createPlugin({ fetcher: async () => { reads++; return hit(); } });
  const question = user("current");
  const start = context();
  await plugin.onRequest({ messages: [user("removed"), question] }, start);
  let ctx = start;
  const follow = id => ({ messages: [user("current"), { role: "assistant", tool_calls: [{ id }] },
    { role: "tool", tool_call_id: id, content: "private" }] });
  for (let round = 0; round < 12; round++) {
    const tools = Array.from({ length: 64 }, (_, i) => ({ id: round + "-" + i }));
    await plugin.onResponse({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: tools } }] }, ctx);
    ctx = context();
    const next = await plugin.onRequest(follow(tools[0].id), ctx);
    assert.match(next.messages[0].content, /fixture memory/);
  }
  assert.equal(await plugin.onRequest(follow("0-0"), context()), undefined);
  assert.equal(reads, 1);
});

test("an unavailable database bounds bursts and the in-memory history without leaking payloads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "magpie-queue-"));
  try {
    const blocked = join(dir, "file");
    await writeFile(blocked, "");
    const activity = createActivity({ dir: blocked, clock: () => 1800000000000 });
    for (let batch = 0; batch < 3; batch++) {
      for (let i = 0; i < 1500; i++) activity.observe({
        action: "recall", code: "hit", agent: "a" + batch, query: "private", bytes: 10
      });
      await Promise.all([activity.flush(), activity.flush()]);
    }
    const summary = await activity.summary();
    assert.equal(summary.source, "session");
    assert.equal(summary.recent.length, 60);
    assert.equal(summary.rows.length, 2000);
    assert.deepEqual(summary.series.map(row => [row.agent, row.n]), [["a1", 976], ["a2", 1024]]);
    assert.doesNotMatch(JSON.stringify(summary), /private/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SQLite retries an idle backlog after recovery, with no lost or duplicated events", { skip: !globalThis.Bun }, async () => {
  // Exit the isolated writer before cleanup so Windows releases its SQLite handles.
  const dir = await mkdtemp(join(tmpdir(), "magpie-sqlite-"));
  try {
    const script = `
      import { createActivity } from ${JSON.stringify(new URL("../lib/activity.mjs", import.meta.url).href)};
      import { Database } from "bun:sqlite";
      import { writeFile, unlink } from "node:fs/promises";
      import { join } from "node:path";
      import assert from "node:assert/strict";
      const dir = join(${JSON.stringify(dir)}, "state");
      let now = 1800000000000;
      await writeFile(dir, "");
      const polled = [];
      const events = createActivity({ dir, clock: () => now, fetcher: async url => {
        polled.push(url);
        return Response.json({ status: "completed" });
      } });
      const emit = () => events.observe({ agent: "fixture", action: "recall", code: "hit" });
      for (let i = 0; i < 500; i++) emit();
      assert.equal((await events.summary()).source, "session");
      await unlink(dir);
      now += 30001;
      const recovered = await events.summary();
      assert.equal(recovered.source, "local");
      assert.equal(recovered.rows[0]?.n, 500);
      const db = new Database(join(dir, "activity.sqlite"));
      db.exec("BEGIN IMMEDIATE");
      for (let i = 0; i < 100; i++) emit();
      await events.flush();
      db.exec("ROLLBACK");
      const snapshots = await Promise.all([events.summary(), events.summary()]);
      assert.deepEqual(snapshots.map(s => s.rows[0]?.n), [600, 600]);
      assert.equal(db.query("SELECT COUNT(*) AS n FROM events").get().n, 300);
      assert.equal((await events.summary()).recent.length, 60);
      const config = { bank: "fixture", hindsight_api: "http://127.0.0.1:8888" };
      for (let i = 0; i < 19; i++) {
        events.observe({ action: "capture", agent: "a", code: "submitted", bank: "fixture",
          operation: String(i).padStart(36, "0") }, config);
      }
      await events.flush();
      now += 3000;
      for (const expected of [8, 16, 19, 19]) {
        await Promise.all(Array.from({ length: 12 }, () => events.poll(config)));
        assert.equal(polled.length, expected);
      }
      assert.equal(new Set(polled).size, 19);
      const final = await events.summary();
      assert.equal(final.rows.find(row => row.code === "completed").n, 19);
      db.close();
    `;
    const result = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a cached trimmed query never pins its 512 KiB source for the lifetime of the session", () => {
  // Measure live objects in a fresh process. Compare against the warmed heap
  // instead of RSS, which includes the runtime and allocator free lists.
  const script = `
    import assert from "node:assert/strict";
    import { createPlugin } from ${JSON.stringify(new URL("../lib/plugin.mjs", import.meta.url).href)};
    let calls = 0;
    const g = createPlugin({ fetcher: async (_, init) => {
      calls++;
      assert.equal(JSON.parse(init.body).query, "question " + calls + "x".repeat(800));
      return Response.json({results: [{text:"fixture memory"}]});
    }});
    function heap() {
      if (globalThis.Bun) Bun.gc(true);
      else globalThis.gc();
      return process.memoryUsage().heapUsed;
    }
    async function send(n) {
      const ctx = { session: "s", origin: "local", protocol: "chat", agent: "claude",
        options: {agents: ["claude"]}, state: {},
        query: "question " + n + "x".repeat(800) + " ".repeat(512 * 1024) };
      const wire = { messages: [{ role: "user", content: "request " + n }] };
      await g.onRequest(wire, ctx);
      assert.ok(wire.messages[0].content.includes("fixture memory"));
    }
    for (let i = 1; i <= 4; i++) await send(i);
    const baseline = heap();
    for (let i = 5; i <= 68; i++) await send(i);
    await new Promise(resolve => setTimeout(resolve, 0));
    const delta = heap() - baseline;
    await send(68);
    assert.equal(calls, 68, "the last entry should still be cached");
    assert.ok(delta < 16 * 1024 * 1024, "retained at least half of the 32 MiB input: " + delta);
  `;
  const flags = globalThis.Bun ? [] : ["--input-type=module", "--expose-gc"];
  const result = spawnSync(process.execPath, [...flags, "-e", script],
    { encoding: "utf8", timeout: 15000, windowsHide: true });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
});
