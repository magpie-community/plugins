import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageService } from "../src/page-service.mjs";
import { listSessions } from "../src/store.mjs";
import { summaryModelsOf } from "../src/catalog.mjs";
import { optionsOf } from "../src/options.mjs";

const nativePrompt = "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\nYour task is to create a detailed summary of the conversation so far.\nREMINDER: Do NOT call any tools. Return a <summary> block.";
async function listen(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}
async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

test("only native Claude summaries use the chosen Magpie model and new gateway credentials", async t => {
  const directory = await mkdtemp(join(tmpdir(), "magpie-summary-model-"));
  const calls = [], catalog = [{ id: "original/main" }, { id: "secondary/flash" }, { id: "auto/flash" }, { id: "other-group/flash", magpie_label: "routing group" }];
  assert.deepEqual(summaryModelsOf(catalog), ["original/main", "secondary/flash"]);
  assert.throws(() => optionsOf({ summaryModel: "auto/flash" }), /summaryModel/);
  let failSummary = false;
  const upstream = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") { res.end(JSON.stringify({ data: catalog })); return; }
    const parts = []; for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts));
    calls.push({ url: req.url, body, headers: req.headers });
    if (failSummary && body.model === "secondary/flash") { res.writeHead(429).end(JSON.stringify({ error: { message: "quota exhausted" } })); return; }
    res.end(JSON.stringify(req.url.endsWith("messages") ? { type: "message", usage: { input_tokens: 10 } } : { status: "completed", usage: { input_tokens: 10 } }));
  });
  const port = await listen(upstream); t.after(() => close(upstream));
  process.env.MAGPIE_ADDR = `127.0.0.1:${port}`;
  const endpoint = `http://127.0.0.1:${port}/primary`;
  await writeFile(join(directory, "relay-routes.json"), JSON.stringify({ original: { endpoints: { responses: endpoint, anthropic: endpoint } } }));
  const probe = createServer(), pagePort = await listen(probe); await close(probe);
  const page = await startPageService({ providers: ["original"], summaryModel: "secondary/flash", triggerOnInterval: false, stateDir: directory, pagePort });
  t.after(() => close(page));
  for (const protocol of ["responses", "anthropic"]) {
    const responses = protocol === "responses", path = responses ? "responses" : "messages";
    const ask = async (text, agent = "claude", child = "", route = `${protocol}-api/${path}`) => {
      const body = { model: "main", [responses ? "input" : "messages"]: [{ role: "user", content: text }], prompt_cache_key: "origin-cache", metadata: { private: "origin" }, max_tokens: 100 };
      return fetch(`http://127.0.0.1:${pagePort}/relay/original/${route}`, { method: "POST", headers: { "user-agent": agent === "claude" ? "claude-cli/2.1.330" : "codex-cli", authorization: "Bearer origin-secret", "x-api-key": "origin-secret", "X-Call-Compact-Session": protocol, "X-Call-Compact-Subagent": child }, body: JSON.stringify(body) });
    };
    assert.equal((await ask("legacy route", "claude", "", `${protocol}/${path}`)).status, 200);
    assert.equal(calls.at(-1).url, `/primary/${path}`);
    assert.equal((await ask("API subpath", "claude", "", `${protocol}-api/${path}/compact?probe=1`)).status, 200);
    assert.equal(calls.at(-1).url, `/primary/${path}/compact?probe=1`);
    for (const text of ["ordinary", "A quote: Your task is to create a detailed summary of the conversation so far"]) {
      assert.equal((await ask(text)).status, 200); assert.equal(calls.at(-1).url, `/primary/${path}`);
    }
    assert.equal((await ask(nativePrompt)).status, 200);
    const alternate = calls.at(-1); assert.equal(alternate.url, `/v1/${path}`); assert.equal(alternate.body.model, "secondary/flash");
    assert.equal(alternate.headers.authorization, "Bearer magpie"); assert.equal(alternate.headers["x-api-key"], undefined); assert.equal(alternate.headers["x-call-compact-session"], undefined);
    assert.equal(alternate.body.metadata, undefined); assert.equal(alternate.body.prompt_cache_key, undefined);
    assert.ok(JSON.stringify(alternate.body).includes(nativePrompt.split("\n")[0]));
    assert.equal((await ask("This session is being continued from a previous conversation that ran out of context. Test summary")).status, 200);
    assert.equal(calls.at(-1).url, `/primary/${path}`);
    const after = (await listSessions(directory)).find(s => s.session === protocol && s.agent === "claude" && s.role === "main");
    assert.equal(after.lastSummaryModel, "secondary/flash"); assert.equal(after.count, 1); assert.equal(after.cycle, 1);
    if (responses) { await ask(nativePrompt, "codex"); assert.equal(calls.at(-1).url, `/primary/${path}`); }
    await ask("ordinary", "claude", "child"); failSummary = true;
    const before = calls.length; assert.equal((await ask(nativePrompt, "claude", "child")).status, 429); assert.equal(calls.length, before + 1);
    const failed = (await listSessions(directory)).find(s => s.session === protocol && s.subagent === "child");
    assert.equal(failed.compactionStage, "failed"); assert.equal(failed.cycle, 0); assert.equal(failed.count, 1);
    failSummary = false;
  }
});
