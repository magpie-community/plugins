import assert from "node:assert/strict";
import test from "node:test";
import { configuration } from "../lib/config.mjs";
import { browseMemories } from "../lib/memories.mjs";

const cfg = configuration({ hindsight_api: "http://127.0.0.1:8888", bank: "hermes" });

test("operation results expose categories without forwarding exception details", async () => {
  const operations = ["HTTP 401", "quota exceeded", "timeout", "another error"].map((reason, i) => ({
    id: String(i), status: "failed", error_message: reason + " private prompt, Bearer fixture-key"
  }));
  const result = await browseMemories(cfg, { mode: "operations" }, { fetcher: async () => Response.json({ operations }) });
  assert.doesNotMatch(JSON.stringify(result), /private prompt|fixture-key/);
  for (const [i, category] of [/授权/, /配额/, /超时/, /日志/].entries()) assert.match(result.items[i].error, category);
});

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
  for (const bank of ["../etc", ".", "..", "bad\nbank", "a/b"]) {
    await assert.rejects(() => browseMemories(cfg, { mode: "stats", bank }, { fetcher: async () => new Response() }));
  }
});

test("browseMemories supports read-only memory, document, tags, document_id/tags filters and scores", async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.includes("/memories/list")) {
      return Response.json({
        total: 1,
        items: [{
          id: "m1", text: "fact one", fact_type: "observation", document_id: "doc-1",
          entities: "Alice, Bob", tags: ["project:x"], state: "valid"
        }]
      });
    }
    if (url.includes("/memories/mem-1")) {
      return Response.json({
        id: "mem-1", text: "x".repeat(20500) + "\0", type: "observation", state: "invalidated",
        invalidation_reason: "superseded", entities: ["Alice"], tags: ["t1"], document_id: "doc-1",
        source_memory_ids: ["src-1"], metadata: { source: "test" }
      });
    }
    if (url.includes("/documents/doc-1")) {
      return Response.json({
        id: "doc-1", original_text: "y".repeat(20100), retain_params: { context: "ctx" },
        tags: ["src"], memory_unit_count: 5, nodes_by_fact_type: { world: 2, experience: 2, observation: 1 },
        document_metadata: { origin: "chat" }
      });
    }
    if (url.includes("/tags?")) {
      return Response.json({ total: 2, items: [{ tag: "project:x", count: 9 }, { tag: "shared", count: 3 }] });
    }
    if (url.endsWith("/memories/recall")) {
      return Response.json({
        results: [
          { id: "r1", text: "matched recall", type: "observation", document_id: "doc-1", entities: ["Alice"], tags: ["project:x"], scores: { final: 0.99, reranker: 0.93, semantic: 0.45 } },
          { id: "r2", text: "   ", type: "world" }
        ]
      });
    }
    throw Error("unexpected " + url);
  };

  const list = await browseMemories(cfg, { mode: "list", document_id: "doc-1", tags: ["project:x"] }, { fetcher });
  assert.ok(seen[0].url.includes("document_id=doc-1"));
  assert.ok(seen[0].url.includes("tags=project%3Ax"));
  assert.ok(seen[0].url.includes("tags_match=any_strict"));
  assert.equal(list.items[0].documentId, "doc-1");
  assert.deepEqual(list.items[0].entities, ["Alice", "Bob"]);

  const detail = await browseMemories(cfg, { mode: "memory", id: "mem-1" }, { fetcher });
  assert.equal(seen[1].method, "GET");
  assert.equal(detail.memory.text.length, 20000);
  assert.equal(detail.memory.truncated, true);
  assert.equal(detail.memory.state, "invalidated");
  assert.equal(detail.memory.invalidationReason, "superseded");
  assert.deepEqual(detail.memory.sourceMemoryIds, ["src-1"]);

  const doc = await browseMemories(cfg, { mode: "document", id: "doc-1" }, { fetcher });
  assert.equal(seen[2].method, "GET");
  assert.equal(doc.document.originalText.length, 20000);
  assert.equal(doc.document.truncated, true);
  assert.equal(doc.document.memoryUnitCount, 5);
  assert.equal(doc.document.metadata.origin, "chat");

  const tags = await browseMemories(cfg, { mode: "tags", q: "proj" }, { fetcher });
  assert.equal(seen[3].method, "GET");
  assert.equal(tags.total, 2);
  assert.equal(tags.items[0].tag, "project:x");

  const recall = await browseMemories(cfg, { mode: "recall", q: "what?", tags: ["project:x"] }, { fetcher });
  assert.equal(recall.total, 1);
  assert.equal(recall.items[0].documentId, "doc-1");
  assert.deepEqual(recall.items[0].scores, { final: 0.99, reranker: 0.93, semantic: 0.45 });
  assert.deepEqual(seen[4].body.tags, ["project:x"]);
  assert.equal(seen[4].body.tags_match, "any_strict");

  for (const badId of ["../etc", ".", "..", "a/b", "id with spaces"]) {
    await assert.rejects(() => browseMemories(cfg, { mode: "memory", id: badId }, { fetcher }));
    await assert.rejects(() => browseMemories(cfg, { mode: "document", id: badId }, { fetcher }));
    await assert.rejects(() => browseMemories(cfg, { mode: "page", id: badId }, { fetcher }));
  }
});

test("browseMemories supports reflect, mental-models, directives, pages, operations, profile and recall parity options", async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/config")) {
      return Response.json({ bank_id: "hermes", config: { reflect_mission: "be exact", disposition_skepticism: 4, enable_reranking: true } });
    }
    if (url.includes("/mental-models?")) {
      return Response.json({ items: [{ id: "mm-1", name: "Rules", source_query: "rules?", content: "Always verify.", tags: ["core"], is_stale: false }] });
    }
    if (url.includes("/directives?")) {
      return Response.json({ items: [{ id: "dir-1", name: "no-guess", content: "Do not guess.", priority: 100, is_active: true }] });
    }
    if (url.endsWith("/pages/tree")) {
      return Response.json({ roots: [{ id: "f1", kind: "folder", name: "Ops", children: [{ id: "kp-1", kind: "page", name: "Lessons", description: "ops notes", is_stale: true }] }] });
    }
    if (url.endsWith("/pages/kp-1")) {
      return Response.json({ id: "kp-1", name: "Lessons", description: "ops notes", body: "# Lessons\nTest first." });
    }
    if (url.includes("/operations?")) {
      return Response.json({ total: 1, operations: [{ id: "op-1", operation_type: "retain", status: "completed", items_count: 2 }] });
    }
    if (url.endsWith("/reflect")) {
      return Response.json({ text: "Synthesized answer.", abstained: false, based_on: { memories: [{}], mental_models: [{}], directives: [] } });
    }
    if (url.endsWith("/memories/recall")) {
      return Response.json({ results: [{ id: "r1", text: "obs match", type: "observation" }] });
    }
    throw Error("unexpected " + url);
  };

  const prof = await browseMemories(cfg, { mode: "profile" }, { fetcher });
  assert.equal(prof.profile.mission, "be exact");
  assert.equal(prof.profile.skepticism, 4);

  const mm = await browseMemories(cfg, { mode: "mental-models" }, { fetcher });
  assert.equal(mm.total, 1);
  assert.equal(mm.items[0].name, "Rules");

  const dirs = await browseMemories(cfg, { mode: "directives" }, { fetcher });
  assert.equal(dirs.items[0].priority, 100);
  assert.equal(dirs.items[0].isActive, true);

  const pages = await browseMemories(cfg, { mode: "pages", q: "lessons" }, { fetcher });
  assert.equal(pages.total, 1);
  assert.equal(pages.items[0].path, "Ops / Lessons");
  assert.equal(pages.items[0].isStale, true);

  const page = await browseMemories(cfg, { mode: "page", id: "kp-1" }, { fetcher });
  assert.match(page.page.text, /Test first/);

  const ops = await browseMemories(cfg, { mode: "operations", limit: 10 }, { fetcher });
  assert.equal(ops.total, 1);
  assert.equal(ops.items[0].type, "retain");

  const ref = await browseMemories(cfg, { mode: "reflect", q: "summary?", budget: "mid" }, { fetcher });
  assert.equal(ref.text, "Synthesized answer.");
  assert.equal(ref.basedOn.memories, 1);
  assert.equal(seen.find(s => s.url.endsWith("/reflect")).body.budget, "mid");

  const rec = await browseMemories(cfg, { mode: "recall", q: "test", budget: "high", types: ["observation"], prefer_observations: true, tags: ["a"], tags_match: "all_strict" }, { fetcher });
  const recBody = seen.find(s => s.url.endsWith("/memories/recall")).body;
  assert.equal(rec.budget, "high");
  assert.equal(recBody.budget, "high");
  assert.deepEqual(recBody.types, ["observation"]);
  assert.equal(recBody.prefer_observations, true);
  assert.equal(recBody.tags_match, "all_strict");
});
