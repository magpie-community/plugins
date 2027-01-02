import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Hindsight, readJson } from "../lib/hindsight.mjs";
import { createPlugin } from "../lib/plugin.mjs";
import { finalAnswer } from "../lib/protocol.mjs";
import { testConnection } from "../page/probe.mjs";

// Run each writer separately so Windows can release SQLite handles before cleanup.
async function withActivity(code) {
  const dir = await mkdtemp(join(tmpdir(), "magpie-history-"));
  try {
    const script = `
      import assert from "node:assert/strict";
      import { createActivity } from ${JSON.stringify(new URL("../lib/activity.mjs", import.meta.url).href)};
      const dir = ${JSON.stringify(dir)};
      ${code}
    `;
    const result = spawnSync(process.execPath, ["-e", script], {
      encoding: "utf8", timeout: 10000, windowsHide: true,
      env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("operation polling expires missing acknowledgements after ten minutes and transient failures after a day",
  { skip: !globalThis.Bun }, () => withActivity(`
    const config = { bank: "fixture", hindsight_api: "https://offline.invalid" };
    const start = 1800000000000;
    const minute = 60000, day = 1440 * minute;
    let age = 0;
    const requests = [0, 0, 0];
    const events = createActivity({ dir, clock: () => start + age, fetcher: async url => {
      const index = Number(url.split("/").pop());
      requests[index]++;
      if (index === 2 && age > day) return Response.json({ status: "completed" });
      return new Response(null, { status: index === 0 ? 404 : 503 });
    } });
    for (const i of [0, 1, 2]) events.observe({ bank: config.bank, action: "capture", agent: "fixture" + i,
      code: "submitted", operation: String(i).padStart(36, "0") }, config);
    await events.flush();
    async function check(at, counts, expected) {
      age = at;
      await events.poll(config);
      assert.deepEqual(requests, counts);
      const summary = await events.summary(48);
      assert.equal(summary.source, "local");
      assert.deepEqual(summary.rows.filter(row => row.code !== "submitted")
        .map(row => [row.agent, row.code, row.n]).sort(), expected);
    }
    await check(10 * minute, [1, 1, 1], []);
    const missing = ["fixture0", "unknown", 1];
    await check(15 * minute, [2, 2, 2], [missing]);
    await check(day, [2, 3, 3], [missing]);
    const final = [missing, ["fixture1", "unknown", 1], ["fixture2", "completed", 1]];
    await check(day + 5 * minute, [2, 4, 4], final);
    await check(day + 10 * minute, [2, 4, 4], final);
  `));

test("policy deduplication survives restarting the SQLite writer while preserving hourly counts",
  { skip: !globalThis.Bun }, () => withActivity(`
    const options = { dir, clock: () => 1800000000000, fetcher: async () => { throw Error("offline"); } };
    const policy = { agent: "fixture", bank: "fixture", action: "policy", code: "native-active" };
    const events = createActivity(options);
    events.observe(policy);
    await events.flush();
    const restarted = createActivity(options);
    restarted.observe(policy);
    const snapshot = await restarted.summary();
    assert.equal(snapshot.source, "local");
    assert.equal(snapshot.rows.find(row => row.action === "policy").n, 2);
    assert.equal(snapshot.recent.filter(row => row.action === "policy").length, 1);
  `));

test("rejected or stalled response cancellation never overrides the HTTP failure", async () => {
  for (const [status, code] of [[403, "unauthorized"], [429, "rate-limited"]]) {
    let cancelled = 0;
    const client = new Hindsight({ hindsight_api: "https://offline.invalid" }, async () => ({
      ok: false, status, body: { cancel() {
        cancelled++;
        return status === 403 ? Promise.reject(Error("stream closed")) : new Promise(() => {});
      } }
    }));
    let timer;
    try {
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("waited for body cancellation")), 1000);
      });
      await assert.rejects(Promise.race([client.request("/health"), limit]), { code });
      assert.equal(cancelled, 1);
    } finally {
      clearTimeout(timer);
    }
  }
});

test("streamed JSON accepts exactly one MiB and rejects one extra byte across chunks", async () => {
  const bytes = Buffer.from('"' + "界".repeat(349524) + 'ab"');
  assert.equal(bytes.length, 1048576);
  function response(extra) {
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(bytes.subarray(0, 2));
      controller.enqueue(bytes.subarray(2));
      if (extra) controller.enqueue(Buffer.from(" "));
      controller.close();
    } }));
  }
  assert.equal(await readJson(response(false)), "界".repeat(349524) + "ab");
  await assert.rejects(readJson(response(true)), { code: "invalid" });
});

test("an oversized success body fails promptly even when stream cancellation never settles", async () => {
  let cancelled = 0;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from("123")); },
    cancel() { cancelled++; return new Promise(() => {}); }
  });
  let timer;
  try {
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("waited for oversized body cancellation")), 500);
    });
    await assert.rejects(Promise.race([readJson({ body }, 2), limit]), { code: "invalid" });
    assert.equal(cancelled, 1);
    assert.equal(body.locked, false);
  } finally {
    clearTimeout(timer);
  }
});

test("legacy function calls, thoughts and non-answer parts never enter final answers", () => {
  assert.equal(finalAnswer({ choices: [{ finish_reason: "stop",
    message: { content: "Preamble", function_call: { name: "legacy" } } }] }, "chat"), "");
  assert.equal(finalAnswer({ stop_reason: "end_turn", content: [
    { type: "thinking", text: "Private" }, { type: "text", text: "Answer" }
  ] }, "anthropic"), "Answer");
  assert.equal(finalAnswer({ candidates: [{ finishReason: "STOP", content: { parts: [
    { thought: true, text: "Private" }, { text: "Answer" }
  ] } }] }, "gemini"), "Answer");
  assert.equal(finalAnswer({ status: "completed", output: [
    { type: "message", role: "user", content: [{ type: "output_text", text: "Input" }] },
    { type: "message", role: "assistant", content: [
      { type: "refusal", text: "Other" }, { type: "output_text", text: "Answer" }
    ] }
  ] }, "responses"), "Answer");
});

test("incremental Responses match custom, computer and MCP approval outputs by the correct ID field", async () => {
  for (const [type, output, key] of [
    ["custom_tool_call", "custom_tool_call_output", "call_id"],
    ["computer_call", "computer_call_output", "call_id"],
    ["mcp_approval_request", "mcp_approval_response", "approval_request_id"]
  ]) {
    const calls = [];
    const plugin = createPlugin({ fetcher: async (url, init) => {
      calls.push(JSON.parse(init.body));
      if (url.endsWith("/recall")) return Response.json({ results: [] });
      return Response.json({ success: true, async: true });
    } });
    const context = () => ({ origin: "local", protocol: "responses", agent: "codex", session: "fixture",
      options: { agents: [], capture: true }, state: {}, success: true });
    const first = context();
    await plugin.onRequest({ input: "Original question" }, first);
    const approval = type === "mcp_approval_request";
    const tool = approval ? { type, id: "expected" } : { type, id: "other", call_id: "expected" };
    await plugin.onResponse({ id: "resp", status: "completed", output_text: "Preamble", output: [tool] }, first);
    assert.equal(calls.length, 1, type);
    for (const id of ["other", "expected"]) {
      const next = context();
      const result = approval ? { approve: true, reason: "private result" } : { output: "private result" };
      await plugin.onRequest({ previous_response_id: "resp", input: [{ type: output, [key]: id, ...result }] }, next);
      await plugin.onResponse({ id: "reply-" + id, status: "completed", output_text: "Final answer" }, next);
      assert.equal(calls.length, id === "other" ? 1 : 2, type);
    }
    assert.equal(calls[1].items[0].content, "User:\nOriginal question\n\nAssistant:\nFinal answer");
    assert.doesNotMatch(JSON.stringify(calls), /Preamble|private result/);
  }
});

test("health failures preserve the bank and elapsed time without probing banks or memories", async () => {
  for (const [response, api, database] of [
    [() => { throw Error("offline"); }, "unavailable", "unverified"],
    [() => Response.json({ version: "unrelated" }), "invalid", "unverified"],
    [() => Response.json({ status: "healthy", database: "disconnected" }), "connected", "unavailable"]
  ]) {
    const calls = [];
    const result = await testConnection({ bank: "fixture" }, async (url, init) => {
      calls.push([new URL(url).pathname, init.method]);
      return response();
    });
    assert.deepEqual(calls, [["/health", "GET"]]);
    assert.equal(result.api, api);
    assert.equal(result.database, database);
    assert.equal(result.bank, "fixture");
    assert.equal(result.bankStatus, "unverified");
    assert.ok(Number.isFinite(result.ms) && result.ms >= 0);
  }
});
