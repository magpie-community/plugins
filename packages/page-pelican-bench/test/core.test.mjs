import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PROMPT, extractArtwork, normalizeModels, PREVIEW_CSP, previewDocument,
  runBenchmark } from "../lib/core.mjs";

const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>';
const models = Array.from({ length: 5 }, (_, i) => ({ id: `vendor/model-${i}` }));

test("extracts complete SVG or HTML from raw output and code fences", () => {
  for (const value of [svg, `作品：\n\`\`\`svg\n${svg}\n\`\`\`\n好了。`, `一些说明\n${svg}\n完成`]) {
    assert.deepEqual(extractArtwork(value), { kind: "svg", code: svg, error: null });
  }
  const html = `<!doctype html><html><body>${svg}<script>void 0;</script></body></html>`;
  assert.equal(extractArtwork(`\`\`\`html\n${html}\n\`\`\``).code, html);
  assert.equal(extractArtwork(html).kind, "html");
});

test("preserves fenced fragments' own inline style but rejects incomplete documents", () => {
  const fragment = `<style>svg{color:red}</style>${svg}`;
  assert.equal(extractArtwork(`\`\`\`html\n${fragment}\n\`\`\``).code, fragment);
  for (const input of ["", "No code today", "<svg><g>", `<html><body>${svg}`]) {
    assert.equal(extractArtwork(input).kind, null);
    assert.ok(extractArtwork(input).error);
  }
});

test("preview CSP is installed before untrusted markup, without network or parent access", () => {
  const doc = previewDocument({ kind: "svg", code: svg });
  assert.ok(doc.indexOf("Content-Security-Policy") < doc.indexOf("<svg"));
  for (const directive of ["connect-src 'none'", "frame-src 'none'", "object-src 'none'", "form-action 'none'", "base-uri 'none'"]) {
    assert.ok(PREVIEW_CSP.includes(directive));
  }
  assert.throws(() => previewDocument(null));
});

test("normalizes only actual model IDs, deduplicates and keeps provider grouping", () => {
  assert.deepEqual(normalizeModels({ data: [{ id: "b/2" }, { id: "b/2" }, { id: "a/1", owned_by: "Alpha" },
    { id: "bad\nid" }, { foo: 1 }, null] }).map((m) => m.id), ["a/1", "b/2"]);
  assert.throws(() => normalizeModels({ error: "not signed in" }));
});

test("bounds concurrency and uses exactly the same prompt for each model", async () => {
  let active = 0;
  let maximum = 0;
  const prompts = [];
  const rows = await runBenchmark({ models, concurrency: 2, generate: async ({ prompt, onText }) => {
    prompts.push(prompt);
    maximum = Math.max(maximum, ++active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    onText(svg);
    active--;
    return { finishReason: "stop" };
  } });
  assert.equal(maximum, 2);
  assert.ok(rows.every((row) => row.status === "completed"));
  assert.deepEqual(prompts, models.map(() => DEFAULT_PROMPT));
});

test("one failing model does not cancel the remaining models and deduplicates selection", async () => {
  const rows = await runBenchmark({ models: [...models, models[0]], generate: async ({ model }) => {
    if (model.id.endsWith("0")) throw new Error("vendor busy");
    return { text: svg, usage: { completion_tokens: 20 }, finishReason: "stop" };
  } });
  assert.equal(rows.length, 5);
  assert.equal(rows.filter((row) => row.status === "failed").length, 1);
  assert.equal(rows.filter((row) => row.status === "completed").length, 4);
});

test("never publishes a preview until the model has finished", async () => {
  const snapshots = [];
  const rows = await runBenchmark({ models: [models[0]], onChange: (value) => snapshots.push(value[0]),
    generate: async ({ onText }) => { onText(svg); return { finishReason: "stop" }; } });
  assert.ok(snapshots.filter((row) => row.status === "running").every((row) => row.artwork === null));
  assert.equal(rows[0].artwork.kind, "svg");
});

test("timeouts move on even when a broken transport ignores abort", async () => {
  const rows = await runBenchmark({ models: [models[0]], timeoutMs: 5,
    generate: () => new Promise(() => {}) });
  assert.equal(rows[0].status, "timeout");
});

test("stopping aborts active work and does not start queued models", async () => {
  const controller = new AbortController();
  let called = 0;
  const rows = await runBenchmark({ models, concurrency: 1, signal: controller.signal,
    generate: async ({ signal }) => {
      called++;
      controller.abort();
      await new Promise((resolve, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    } });
  assert.equal(called, 1);
  assert.ok(rows.every((row) => row.status === "cancelled"));
});

test("empty output and non-code output have honest statuses", async () => {
  const rows = await runBenchmark({ models: [models[0]], generate: async () => ({ text: "I cannot draw" }) });
  assert.equal(rows[0].status, "no-artwork");
  assert.ok(rows[0].output);
});

test("validates requested bounds before making any request", async () => {
  let called = false;
  const generate = async () => { called = true; return { text: svg }; };
  for (const options of [{ models: [] }, { prompt: "" }, { concurrency: 20 }, { timeoutMs: 0 }]) {
    await assert.rejects(runBenchmark({ models, generate, ...options }));
  }
  assert.equal(called, false);
});

test("total output budget bounds the round and stops unstarted models", async () => {
  let count = 0;
  const rows = await runBenchmark({ models, concurrency: 1, maxTotalOutputChars: svg.length + 1,
    generate: async ({ onText }) => { count++; onText(svg); return { finishReason: "stop" }; } });
  assert.equal(count, 2);
  assert.equal(rows[0].status, "completed");
  assert.ok(rows.slice(1).every((row) => row.status === "failed"));
  assert.ok(rows.reduce((n, row) => n + row.output.length, 0) <= svg.length + 1);
});
