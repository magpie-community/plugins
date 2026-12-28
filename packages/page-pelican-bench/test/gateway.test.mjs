import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createGateway, gatewayFailure, localGateway, parseChatResponse, PELICAN_USER_AGENT } from "../lib/gateway.mjs";

const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>鹈鹕骑车</text></svg>';
const delta = (content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\r\n\r\n`;
const stop = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n';

function streaming(text, bytes = 7) {
  const data = new TextEncoder().encode(text);
  let index = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (index >= data.length) { controller.close(); return; }
    controller.enqueue(data.slice(index, index += bytes));
  } }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

test("gateway endpoints are restricted to loopback, including wildcard bind translation", () => {
  for (const address of ["127.0.0.1:3425", "0.0.0.0:3425", "[::]:3425"]) {
    assert.equal(localGateway(address), "http://127.0.0.1:3425");
  }
  assert.equal(localGateway("[::1]:3425"), "http://[::1]:3425");
  for (const address of ["https://example.com", "http://127.0.0.1:3425/elsewhere", "http://user:pass@127.0.0.1:3425", "http://localhost/?key=abc"]) {
    assert.throws(() => localGateway(address));
  }
});

test("SSE handles UTF-8 split across chunks, CRLF and usage while excluding reasoning", async () => {
  let text = "";
  const response = streaming(': heartbeat\r\n\r\ndata: {"choices":[{"delta":{"reasoning_content":"private reasoning"}}]}\n\n'
    + delta(svg) + stop + 'data: {"choices":[],"usage":{"completion_tokens":99}}\n\ndata: [DONE]\n\n', 1);
  const result = await parseChatResponse(response, { onText: (chunk) => { text += chunk; } });
  assert.equal(text, svg);
  assert.equal(result.finishReason, "stop");
  assert.equal(result.usage.completion_tokens, 99);
});

test("supports final SSE event without newline but does not mistake EOF for completion", async () => {
  assert.equal((await parseChatResponse(streaming(delta(svg) + stop + "data: [DONE]"))).finishReason, "stop");
  await assert.rejects(parseChatResponse(streaming(delta(svg))), /提前中断/);
  await assert.rejects(parseChatResponse(streaming("data: not-json\n\n")), /无效/);
  await assert.rejects(parseChatResponse(streaming('data: {"error":{"message":"upstream"}}\n\n')), /生成中报告错误/);
});

test("accepts a non-streaming JSON response and does not surface upstream error bodies", async () => {
  let output;
  const result = await parseChatResponse(Response.json({ choices: [{ message: { content: svg }, finish_reason: "stop" }] }),
    { onText: (text) => { output = text; } });
  assert.equal(result.finishReason, "stop");
  assert.equal(output, svg);
  await assert.rejects(parseChatResponse(new Response("Bearer secret-must-not-leak", { status: 429 })),
    (error) => error.message.includes("429") && !error.message.includes("secret-must-not-leak"));
});

test("a malicious SSE event cannot evade the cumulative event memory limit", async () => {
  const line = `data: ${"x".repeat(10_000)}\n`;
  await assert.rejects(parseChatResponse(streaming(line.repeat(108), 20_000)), /事件超过上限/);
});

test("upstream errors have safe actionable classifications without reflecting credentials", async () => {
  for (const [message, status, expected] of [
    ["loop detected: request looped back from upstream https://private.example?key=must-not-leak", 400, /请求回环/],
    ["context window exceeded", 0, /上下文/],
    ["too many requests", 429, /限流/],
    ["invalid api key secret-must-not-leak", 401, /认证/],
    ["connection lost mid-reply", 0, /连接/],
    ["service temporarily unavailable", 0, /暂时不可用/],
    ["arbitrary internal secret-must-not-leak", 0, /用量页面/],
  ]) {
    const error = gatewayFailure({ message }, status, true);
    assert.match(error.message, expected);
    assert.ok(!error.message.includes("must-not-leak"));
    assert.ok(!error.message.includes("private.example"));
  }
  await assert.rejects(parseChatResponse(streaming('data: {"error":{"message":"loop detected secret-must-not-leak"}}\n\n')),
    (error) => error.message.includes("请求回环") && !error.message.includes("secret-must-not-leak"));
});

test("uses Magpie's caller key server-side only, with unchanged IDs and no vendor credentials", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pelican-lab-test-"));
  t.after(async () => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    assert.ok(basename(dir).startsWith("pelican-lab-test-"));
    await rm(dir, { recursive: true });
  });
  await writeFile(join(dir, "settings.json"), JSON.stringify({ port: 3426 }));
  await writeFile(join(dir, "caller-keys.json"), JSON.stringify([{ secret: "mock-gateway-key", name: "test" }]));
  const requests = [];
  const gateway = createGateway({ configDir: dir, env: {}, requestMode: "chat", fetcher: async (url, options) => {
    requests.push({ url, options });
    return requests.length === 1 ? Response.json({ data: [{ id: "vendor/model", display_name: "真实目录名称" }] })
      : streaming(delta(svg) + stop + "data: [DONE]\n\n");
  } });
  const models = await gateway.listModels();
  assert.equal(models[0].name, "真实目录名称");
  assert.ok(!JSON.stringify(models).includes("mock-gateway-key"));
  await gateway.generate({ model: models[0], prompt: "same prompt", signal: new AbortController().signal });
  assert.equal(requests[0].url, "http://127.0.0.1:3426/v1/models");
  assert.equal(requests[1].url, "http://127.0.0.1:3426/v1/chat/completions");
  assert.equal(requests[1].options.headers.authorization, "Bearer mock-gateway-key");
  assert.equal(requests[1].options.headers["user-agent"], PELICAN_USER_AGENT);
  assert.equal(requests[1].options.redirect, "error");
  assert.deepEqual(JSON.parse(requests[1].options.body), { model: "vendor/model", messages: [{ role: "user", content: "same prompt" }], stream: true });
  assert.ok(!requests[1].options.body.includes("mock-gateway-key"));
});

test("an exact enabled gatewayKeyName is selected; missing or ambiguous names never fall back", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pelican-lab-key-test-"));
  t.after(async () => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    assert.ok(basename(dir).startsWith("pelican-lab-key-test-"));
    await rm(dir, { recursive: true });
  });
  await writeFile(join(dir, "caller-keys.json"), JSON.stringify([
    { secret: "first-key", name: "first" }, { secret: "chosen-key", name: "exact" },
    { secret: "disabled-key", name: "off", disabled: true },
  ]));
  const requests = [];
  const gateway = createGateway({ configDir: dir, env: {}, gatewayKeyName: "exact", fetcher: async (url, options) => {
    requests.push({ url, options });
    return Response.json({ data: [] });
  } });
  await gateway.listModels();
  assert.equal(requests[0].options.headers.authorization, "Bearer chosen-key");
  assert.equal(requests[0].options.headers["user-agent"], PELICAN_USER_AGENT);

  for (const [name, entries] of [
    ["missing", [{ secret: "fallback", name: "first" }]],
    ["duplicate", [{ secret: "one", name: "duplicate" }, { secret: "two", name: "duplicate" }]],
    ["disabled", [{ secret: "other", name: "other" }, { secret: "disabled", name: "disabled", disabled: true }]],
  ]) {
    await writeFile(join(dir, "caller-keys.json"), JSON.stringify(entries));
    const notSelected = createGateway({ configDir: dir, env: {}, gatewayKeyName: name,
      fetcher: async () => { assert.fail("an invalid explicit selector must not call any gateway"); } });
    await assert.rejects(notSelected.listModels(), /指定的 Magpie 调用密钥名/);
  }
});

test("explicit environment gateway keys outrank the optional exact-name selector", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pelican-lab-env-test-"));
  t.after(async () => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    assert.ok(basename(dir).startsWith("pelican-lab-env-test-"));
    await rm(dir, { recursive: true });
  });
  for (const keyName of ["MAGPIE_API_KEY", "MAGPIE_GATEWAY_KEY"]) {
    const calls = [];
    const gateway = createGateway({ configDir: dir,
      env: { MAGPIE_ADDR: "127.0.0.1:3425", [keyName]: "explicit-env-key" },
      gatewayKeyName: "missing", fetcher: async (url, options) => {
        calls.push({ url, options });
        return Response.json({ data: [] });
      } });
    await gateway.listModels();
    assert.equal(calls[0].options.headers.authorization, "Bearer explicit-env-key");
  }
});

test("legacy request-mode migration leaves persisted monitor settings and artwork untouched", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pelican-lab-migrate-test-"));
  t.after(async () => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    assert.ok(basename(dir).startsWith("pelican-lab-migrate-test-"));
    await rm(dir, { recursive: true });
  });
  const storeDir = join(dir, "pelican-bench");
  await mkdir(storeDir);
  const path = join(storeDir, "monitor.json");
  const saved = JSON.stringify({ config: { enabled: true, models: ["mock/model"], intervalMs: 10_800_000 },
    history: [{ id: "old-round", status: "completed" }], health: [{ id: "mock/model", lastArtwork: { kind: "svg", code: "<svg>retained</svg>" } }] });
  await writeFile(path, saved);
  const gateway = createGateway({ configDir: dir, env: {}, requestMode: "codex", codexUserAgent: "ignored-UA",
    fetcher: async () => Response.json({ data: [] }) });
  assert.equal(gateway.requestMode, "responses");
  await gateway.listModels();
  assert.equal(await readFile(path, "utf8"), saved);
});
