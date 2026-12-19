import assert from "node:assert/strict";
import test from "node:test";
import { configuration } from "../lib/config.mjs";
import { browseMemories } from "../lib/memories.mjs";

const cfg = configuration({ hindsight_api: "http://127.0.0.1:8888", bank: "hermes" });

test("browseMemories reads stats, list, documents and semantic recall cleanly", async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/stats")) {
      return Response.json({
        total_nodes: 120, total_documents: 12, total_observations: 30, total_links: 400,
        pending_operations: 0, failed_operations: 1,
        nodes_by_fact_type: { world: 40, experience: 50, observation: 30 },
        last_memory_write_at: "2026-12-19T00:00:00Z"
      });
    }
    if (url.includes("/memories/list")) {
      return Response.json({
        total: 1,
        items: [{ id: "m1", text: "a".repeat(700) + "\0", fact_type: "observation", tags: ["t1"], proof_count: 2 }]
      });
    }
    if (url.includes("/documents")) {
      return Response.json({
        total: 1,
        items: [{ id: "d1", text_length: 100, memory_unit_count: 3, retain_params: { context: "note" }, tags: ["src"] }]
      });
    }
    if (url.endsWith("/memories/recall")) {
      return Response.json({
        results: [{ id: "r1", text: "prefers concise Chinese", type: "observation", tags: ["pref"] }]
      });
    }
    throw Error("unexpected " + url);
  };

  const stats = await browseMemories(cfg, { mode: "stats" }, { fetcher });
  assert.equal(stats.stats.totalNodes, 120);
  assert.equal(stats.stats.byType.world, 40);

  const list = await browseMemories(cfg, { mode: "list", q: "alpha", type: "observation", limit: 100 }, { fetcher });
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].text.length, 601);
  assert.ok(!list.items[0].text.includes("\0"));
  assert.ok(seen[1].url.includes("limit=30"));
  assert.ok(seen[1].url.includes("q=alpha"));
  assert.ok(seen[1].url.includes("type=observation"));

  const docs = await browseMemories(cfg, { mode: "documents", q: "note" }, { fetcher });
  assert.equal(docs.items[0].context, "note");
  assert.equal(docs.items[0].memoryCount, 3);

  const recall = await browseMemories(cfg, { mode: "recall", q: "language?" }, { fetcher });
  assert.equal(recall.items[0].text, "prefers concise Chinese");
  assert.equal(seen[3].body.budget, "low");

  const emptyRecall = await browseMemories(cfg, { mode: "recall", q: "   " }, { fetcher });
  assert.deepEqual(emptyRecall.items, []);
  assert.equal(seen.length, 4);
});

test("browseMemories rejects invalid bank names", async () => {
  await assert.rejects(() => browseMemories(cfg, { mode: "stats", bank: "../etc" }, { fetcher: async () => new Response() }));
});
