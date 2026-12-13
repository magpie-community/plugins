import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { createGateway, CODEX_INSTRUCTIONS, CODEX_USER_AGENT, parseResponsesResponse } from "../lib/gateway.mjs";
import { runBenchmark } from "../lib/core.mjs";

const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>鹈鹕骑车🚲</text></svg>';
const event = (type, body = {}, newline = "\n") => `event: ${type}${newline}data: ${JSON.stringify({ type, ...body })}${newline}${newline}`;
const message = (text) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const completed = (text = svg, usage) => event("response.completed", { response: { status: "completed", output: [message(text)], usage } });
const delta = (text, indices = {}) => event("response.output_text.delta", { output_index: 0, content_index: 0, delta: text, ...indices });
const done = (text, indices = {}) => event("response.output_text.done", { output_index: 0, content_index: 0, text, ...indices });
function streaming(text, bytes = 7) {
  const data = new TextEncoder().encode(text);
  let index = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (index >= data.length) { controller.close(); return; }
    controller.enqueue(data.slice(index, index += bytes));
  } }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}
async function parse(text, bytes) {
  let output = "";
  const result = await parseResponsesResponse(streaming(text, bytes), { onText: (chunk) => { output += chunk; } });
  return { output, ...result };
}
const gatewayOptions = { env: { MAGPIE_ADDR: "127.0.0.1:3425", MAGPIE_API_KEY: "mock-only-key" } };
const generation = { model: { id: "mock/model" }, prompt: "同一道题", signal: new AbortController().signal };

test("Responses decodes split UTF-8/CRLF and deduplicates all snapshots while excluding reasoning", async () => {
  const source = ": heartbeat\r\n\r\n"
    + event("response.reasoning_text.delta", { delta: "private reasoning must not appear" }, "\r\n")
    + delta(svg.slice(0, 20)) + delta(svg.slice(20)) + done(svg)
    + event("response.output_item.done", { output_index: 0, item: message(svg) })
    + completed(svg, { input_tokens: 10, output_tokens: 20, total_tokens: 30 });
  const result = await parse(source, 1);
  assert.equal(result.output, svg);
  assert.equal(result.finishReason, "stop");
  assert.deepEqual(result.usage, { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 });
});

test("Responses accepts final event without newline and does not require Chat's DONE marker", async () => {
  assert.equal((await parse(delta(svg) + completed().trimEnd())).output, svg);
  assert.equal((await parse(completed())).output, svg);
  assert.equal((await parse(done(svg) + completed())).output, svg);
  assert.equal((await parse(event("response.output_item.done", { item: message(svg) }) + completed())).output, svg);
});

test("Responses tracks multiple text parts without duplicating text done or completed snapshots", async () => {
  const first = svg.slice(0, 20), second = svg.slice(20);
  const source = delta(first) + done(first)
    + delta(second, { content_index: 1 }) + done(second, { content_index: 1 })
    + event("response.completed", { response: { status: "completed", output: [{ type: "message", role: "assistant",
      content: [{ type: "output_text", text: first }, { type: "output_text", text: second }] }] } });
  assert.equal((await parse(source)).output, svg);
});

test("Responses handles SSE event-name fallback, multiline data and unknown future events", async () => {
  const source = event("response.future.event", { ignored: true })
    + 'event: response.output_text.delta\ndata: {\ndata: "delta":"<svg></svg>"\ndata: }\n\n'
    + completed("<svg></svg>");
  assert.equal((await parse(source)).output, "<svg></svg>");
});

test("Responses rejects EOF, DONE alone, malformed data and mismatched final snapshots", async () => {
  for (const source of [delta(svg), delta(svg) + "data: [DONE]\n\n", 'data: {bad}\n\n',
    delta(svg) + done("different"), delta(svg) + completed("different"),
    event("response.completed"), event("response.completed", { response: {} }),
    event("response.completed", { response: { status: "completed" } }),
    event("response.completed", { response: { status: "failed" } })]) {
    await assert.rejects(parse(source), /提前中断|无效|不一致|未完整结束/);
  }
});

test("a sparse out-of-order text stream is rejected rather than publishing reordered artwork", async () => {
  const source = delta("second", { content_index: 1 })
    + event("response.output_item.done", { item: { type: "message", role: "assistant",
      content: [{ type: "output_text", text: "first" }, { type: "output_text", text: "second" }] } })
    + completed("firstsecond");
  await assert.rejects(parse(source), /不一致/);
});

test("Responses failure, incomplete and refusal remain failures even after a complete SVG", async () => {
  for (const failure of [event("error", { code: "server_error", message: "secret-must-not-leak" }),
    event("error", { error: { message: "invalid api key secret-must-not-leak" } }),
    event("response.failed", { response: { status: "failed", error: { message: "loop detected secret-must-not-leak" } } }),
    event("response.incomplete", { response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } }),
    event("response.refusal.delta", { delta: "secret-must-not-leak" })]) {
    await assert.rejects(parse(delta(svg) + failure), (error) => !error.message.includes("must-not-leak"));
  }
  const records = await runBenchmark({ models: [generation.model], prompt: generation.prompt,
    generate: (input) => parseResponsesResponse(streaming(delta(svg) + event("response.incomplete")), input) });
  assert.equal(records[0].status, "failed");
  assert.equal(records[0].artwork, null);
});

test("Responses JSON fallback extracts only assistant output_text, with normalized token usage", async () => {
  let text = "";
  const result = await parseResponsesResponse(Response.json({ status: "completed",
    output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "private" }] }, message(svg)],
    usage: { input_tokens: 3, output_tokens: 4 } }), { onText: (chunk) => { text += chunk; } });
  assert.equal(text, svg);
  assert.deepEqual(result.usage, { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 });
  for (const data of [{ status: "in_progress", output: [message(svg)] }, { choices: [] },
    { status: "incomplete", output: [message(svg)] }, { error: { message: "secret-must-not-leak" } }]) {
    await assert.rejects(parseResponsesResponse(Response.json(data)), (error) => !error.message.includes("must-not-leak"));
  }
  await assert.rejects(parseResponsesResponse(new Response("secret-must-not-leak", { status: 403 })),
    (error) => error.message.includes("403") && !error.message.includes("must-not-leak"));
});

test("Responses enforces output, event and non-streaming memory limits", async () => {
  await assert.rejects(parse(delta("x".repeat(1_000_001)), 40_000), /输出超过/);
  await assert.rejects(parse(`data: ${"x".repeat(10_000)}\n`.repeat(108), 20_000), /事件超过/);
  await assert.rejects(parseResponsesResponse(new Response("x".repeat(1_065_537))), /超过/);
  await assert.rejects(parse(delta("x", { output_index: -1 })), /文本序号/);
});

test("Responses cancellation interrupts a stalled reader and releases its stream", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "content-type": "text/event-stream" } });
  const pending = parseResponsesResponse(response, { signal: controller.signal });
  controller.abort(new DOMException("stopped", "AbortError"));
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(cancelled, true);
  assert.equal(response.body.locked, false);
});

test("default generation sends a Codex-style Responses request, with isolated sessions and unchanged model/prompt", async () => {
  const requests = [];
  const gateway = createGateway({ ...gatewayOptions, fetcher: async (url, options) => {
    requests.push({ url, options });
    return streaming(completed());
  } });
  assert.equal(gateway.requestMode, "codex");
  await gateway.generate(generation);
  await gateway.generate(generation);
  const { url, options } = requests[0];
  assert.equal(url, "http://127.0.0.1:3425/v1/responses");
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "error");
  assert.equal(options.signal, generation.signal);
  assert.equal(options.headers.authorization, "Bearer mock-only-key");
  assert.equal(options.headers.accept, "text/event-stream");
  assert.equal(options.headers.originator, "codex_cli_rs");
  assert.equal(options.headers["user-agent"], CODEX_USER_AGENT);
  assert.match(options.headers["session-id"], /^[a-f0-9-]{36}$/);
  for (const header of ["thread-id", "x-client-request-id", "x-magpie-session"]) {
    assert.equal(options.headers[header], options.headers["session-id"]);
  }
  assert.notEqual(options.headers["session-id"], requests[1].options.headers["session-id"]);
  assert.equal(options.headers["x-magpie-caller-agent"], undefined);
  assert.deepEqual(JSON.parse(options.body), { model: generation.model.id,
    input: [{ type: "message", role: "developer", content: [{ type: "input_text", text: CODEX_INSTRUCTIONS }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: generation.prompt }] }],
    tools: [], tool_choice: "auto", parallel_tool_calls: false, store: false, stream: true,
    client_metadata: { session_id: options.headers["session-id"], thread_id: options.headers["thread-id"] } });
  assert.ok(!options.body.includes("mock-only-key"));
});

test("Codex headers are confined to generation; configurable UA is validated; rejected calls never silently retry Chat", async () => {
  const requests = [];
  const gateway = createGateway({ ...gatewayOptions, codexUserAgent: "codex_cli_rs/custom (owned-test)", fetcher: async (url, options) => {
    requests.push({ url, options });
    return url.endsWith("/models") ? Response.json({ data: [{ id: "mock/model" }] }) : new Response("secret-must-not-leak", { status: 400 });
  } });
  await gateway.listModels();
  await assert.rejects(gateway.generate(generation), /400/);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.headers.originator, undefined);
  assert.equal(requests[1].options.headers["user-agent"], "codex_cli_rs/custom (owned-test)");
  for (const bad of ["", "hello\r\nx-injected: yes", "a".repeat(513), "中文", 123]) {
    assert.throws(() => createGateway({ codexUserAgent: bad }), /codexUserAgent/);
  }
  assert.throws(() => createGateway({ requestMode: "guess" }), /requestMode/);
});

test("real loopback HTTP mock receives Codex wire headers and body and streams back the artwork", async (t) => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    calls.push({ path: req.url, headers: req.headers, body: JSON.parse(text) });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(delta(svg) + completed());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const gateway = createGateway({ env: { MAGPIE_ADDR: `127.0.0.1:${server.address().port}`, MAGPIE_API_KEY: "mock-local-only" } });
  const records = await runBenchmark({ models: [generation.model], prompt: generation.prompt, generate: (input) => gateway.generate(input) });
  assert.equal(records[0].status, "completed");
  assert.equal(records[0].output, svg);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/v1/responses");
  assert.equal(calls[0].headers.originator, "codex_cli_rs");
  assert.equal(calls[0].headers["user-agent"], CODEX_USER_AGENT);
  assert.equal(calls[0].body.input.at(-1).content[0].text, generation.prompt);
});
