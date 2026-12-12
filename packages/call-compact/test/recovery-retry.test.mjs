import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPageService } from "../src/page-service.mjs";
import { listSessions } from "../src/store.mjs";
import { CLAUDE_SUMMARY_PREFIX } from "../src/protocol.mjs";

const nativePrompt = "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\nYour task is to create a detailed summary of the conversation so far.\nREMINDER: Do NOT call any tools. Return a <summary> block.";
async function listen(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}
async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

for (const client of ["codex-cli", "orca_desktop", "t3_code"]) {
  for (const stream of [false, true]) {
    test(`${client} recovers a ${stream ? "SSE" : "HTTP"} turn cap and completes native compaction`, async t => {
      const directory = await mkdtemp(join(tmpdir(), "call-compact-codex-recovery-"));
      const upstream = createServer(async (req, res) => {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        res.setHeader("content-type", "application/json");
        if (body.input?.some(item => ["compaction_trigger", "compaction"].includes(item.type))) {
          res.end(JSON.stringify({
            id: "summary-response",
            status: "completed",
            output: [{ type: "compaction", id: "summary", encrypted_content: "compacted" }],
            usage: { input_tokens: 80 },
          }));
          return;
        }
        const error = {
          type: "invalid_request_error",
          code: "session_turn_limit_exceeded",
          message: "This conversation has reached 100 model turns.",
        };
        if (stream) {
          const events = [
            { type: "response.created", response: { id: "upstream-original", status: "in_progress" } },
            { type: "response.failed", response: { id: "upstream-original", status: "failed", error } },
          ];
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
        } else res.writeHead(400).end(JSON.stringify({ error }));
      });
      const upstreamPort = await listen(upstream); t.after(() => close(upstream));
      await writeFile(join(directory, "relay-routes.json"), JSON.stringify({
        original: { endpoints: { responses: `http://127.0.0.1:${upstreamPort}` } },
      }));
      const probe = createServer(), pagePort = await listen(probe); await close(probe);
      const options = { providers: ["original"], triggerOnInterval: false, stateDir: directory, pagePort };
      const page = await startPageService(options); t.after(() => close(page));
      const endpoint = `http://127.0.0.1:${pagePort}/relay/original/responses-api/v1/responses`;
      const headers = { "content-type": "application/json", "user-agent": `${client}/0.174.0` };
      const send = input => fetch(endpoint, {
        method: "POST", headers, body: JSON.stringify({
          model: "main", stream, input,
          client_metadata: {
            session_id: "codex-turn-limit", thread_id: "codex-turn-limit",
            "x-codex-turn-metadata": JSON.stringify({ session_id: "codex-turn-limit", thread_id: "codex-turn-limit" }),
          },
        }),
      });

      const recovered = await send([{ role: "user", content: "old conversation" }]);
      assert.equal(recovered.status, 200);
      let signal;
      if (stream) {
        const events = (await recovered.text()).split(/\r?\n/)
          .filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
        assert.deepEqual(events.map(event => event.type), ["response.created", "response.completed"]);
        assert.equal(events[0].response.id, events[1].response.id);
        signal = events[1].response;
      } else signal = await recovered.json();
      assert.match(signal.id, /^resp_call_compact_/);
      assert.equal(signal.end_turn, false);
      assert.deepEqual(signal.output, []);
      assert.ok(signal.usage.input_tokens > 0);

      const compacted = await send([{ type: "compaction_trigger" }]);
      assert.equal(compacted.status, 200);
      assert.equal((await compacted.json()).status, "completed");
      await send([{ type: "compaction", id: "summary", encrypted_content: "compacted" }]);

      const [state] = await listSessions(directory);
      assert.equal(state.turnLimitErrors, 1);
      assert.equal(state.turnLimitPending, false);
      assert.equal(state.cycle, 1);
      assert.equal(state.count, 1);
      assert.ok(state.events.some(event => event.type === "recovery-signal"));
      assert.ok(state.events.some(event => event.type === "compaction"));
    });
  }
}

for (const protocol of ["responses", "anthropic"]) {
  for (const stream of [false, true]) {
    test(`${protocol} ${stream ? "SSE" : "JSON"}: a consumed Claude recovery remains armed through retries, restart and a failed summary`, async t => {
      const directory = await mkdtemp(join(tmpdir(), "call-compact-recovery-retry-"));
      const calls = [];
      let failSummary = true;
      const upstream = createServer(async (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/v1/models") {
          res.end(JSON.stringify({ data: [{ id: "secondary/flash" }] })); return;
        }
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        calls.push(body.model);
        if (body.model === "secondary/flash") {
          if (failSummary === "html") {
            res.writeHead(502, { "content-type": "text/html" });
            res.end("<html>private gateway error page</html>"); return;
          }
          if (failSummary) {
            res.writeHead(502, { "x-request-id": "summary-failed-id" });
            res.end(JSON.stringify({ error: { type: "api_error", code: "upstream_unavailable", message: "private error text" } })); return;
          }
          res.end(JSON.stringify(protocol === "responses" ? { status: "completed", output: [], usage: {} } : { type: "message", content: [], usage: {} })); return;
        }
        const history = body.input || body.messages;
        if (history[0].content.startsWith(CLAUDE_SUMMARY_PREFIX) || body.model === "sibling") {
          if (history[0].content.startsWith(CLAUDE_SUMMARY_PREFIX)) res.setHeader("content-type", "text/event-stream");
          res.end(JSON.stringify(protocol === "responses" ? { status: "completed", usage: {} } : { type: "message", usage: {} })); return;
        }
        const error = { type: "session_turn_limit_exceeded", code: "session_turn_limit_exceeded", message: "This conversation has reached 100 model turns." };
        if (stream) {
          const event = protocol === "responses" ? { type: "response.failed", response: { status: "failed", error } } : { type: "error", error };
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        } else res.writeHead(400).end(JSON.stringify({ error }));
      });
      const port = await listen(upstream); t.after(() => close(upstream));
      process.env.MAGPIE_ADDR = `127.0.0.1:${port}`;
      await writeFile(join(directory, "relay-routes.json"), JSON.stringify({ original: { endpoints: { [protocol]: `http://127.0.0.1:${port}` } } }));
      const probe = createServer(), pagePort = await listen(probe); await close(probe);
      const options = { providers: ["original"], summaryModel: "secondary/flash", triggerOnInterval: false, stateDir: directory, pagePort };
      let page = await startPageService(options); t.after(() => close(page));
      const ask = async (text = "old history", child = "", model = "main") => {
        const reply = await fetch(`http://127.0.0.1:${pagePort}/relay/original/${protocol}-api/${protocol === "responses" ? "responses" : "v1/messages"}`, {
          method: "POST", headers: { "user-agent": "claude-cli/2.1.330 (external, claude-desktop-3p, agent-sdk/0.3.330)", "content-type": "application/json", authorization: "Bearer must-not-log", "X-Call-Compact-Session": "shared-session", "X-Call-Compact-Subagent": child },
          body: JSON.stringify({ model, stream, [protocol === "responses" ? "input" : "messages"]: [{ role: "user", content: text }], max_tokens: 100 }),
        });
        return { status: reply.status, body: reply.headers.get("content-type").includes("json") ? await reply.json() : await reply.text() };
      };
      // A background request can consume the first signal before the foreground
      // retries the same session. Persist that state across a host restart.
      assert.match(JSON.stringify((await ask()).body), /prompt is too long/);
      await close(page); page = await startPageService(options);
      const before = calls.length;
      for (let n = 0; n < 3; n++) assert.match(JSON.stringify((await ask()).body), /prompt is too long/);
      assert.equal(calls.length, before, "old-history retries must stay local after the first upstream cap");
      assert.equal((await ask(nativePrompt)).status, 502);
      assert.match(JSON.stringify((await ask()).body), /prompt is too long/);
      let [main] = await listSessions(directory);
      assert.equal(main.count, 1); assert.equal(main.cycle, 0);
      assert.equal(main.turnLimitPending, true); assert.equal(main.compactionStage, "failed");
      assert.equal((await ask("sibling continues", "sibling", "sibling")).status, 200);
      failSummary = "html";
      assert.equal((await ask(nativePrompt)).status, 502);
      main = (await listSessions(directory)).find(row => row.role === "main");
      assert.equal(main.compactionStage, "failed"); assert.equal(main.turnLimitPending, true);
      failSummary = false;
      assert.equal((await ask(nativePrompt)).status, 200);
      await ask(CLAUDE_SUMMARY_PREFIX + " installed summary");
      const rows = await listSessions(directory);
      main = rows.find(row => row.role === "main");
      assert.equal(main.count, 1); assert.equal(main.cycle, 1); assert.equal(main.turnLimitPending, false);
      assert.equal(main.lastResponse, "completed", "JSON mislabeled as SSE must still confirm a successful continuation");
      assert.equal(rows.find(row => row.subagent === "sibling").cycle, 0);
      const files = await readdir(join(directory, "logs"));
      const log = (await Promise.all(files.map(file => readFile(join(directory, "logs", file), "utf8")))).join("");
      const events = log.trim().split("\n").map(line => JSON.parse(line));
      assert.ok(events.some(row => row.type === "recovery-prompt"));
      assert.ok(events.some(row => row.type === "compaction-failed" && row.status === 502 && row.upstreamRequestId === "summary-failed-id"));
      assert.ok(events.some(row => row.type === "compaction" && row.cycle === 1));
      for (const secret of ["must-not-log", "old history", "installed summary", "private error text", "private gateway error page"]) assert.equal(log.includes(secret), false);
    });
  }
}
